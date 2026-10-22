/*
 * 時間で区切ったチェーンの読み取り（SPEC §8.3: ネットワークの段は 20 秒で打ち切る）と、
 * /c で使う、リレーを先に読み WhatsOnChain に代える読み取り（§7.5）。
 * 20 秒はリレーと WoC にそれぞれ与える。まとめて 1 つの時計で区切ると、リレーが時間切れになった瞬間に
 * 代わりの読み取りも切れ、WoC の答えが必ず捨てられるため
 */
import {
    type AbortableChainReader,
    type BesignNetwork,
    type ChainError,
    type ChainReader,
    type ChainResult,
    FallbackChainReader,
    type HeaderInfo,
    type ReadOptions,
    type SpentInfo,
    type TscProof,
    type TxStatusInfo,
} from "@printhash/bsc"

export const NETWORK_STAGE_TIMEOUT_MS = 20_000
/* それぞれの持ち時間の上に足す、外側の見張りの余裕 */
export const STAGE_GUARD_MARGIN_MS = 1_000

type ChainSource = ChainError["source"]

function timeoutError(ms: number, source: ChainSource): ChainError {
    return { code: "TIMEOUT", message: `no answer within ${ms} ms`, source }
}

/* ms のうちに終わらなければ TIMEOUT のエラーにする。例外にはしない */
export async function withChainTimeout<T>(
    p: Promise<ChainResult<T>>,
    ms: number,
    source: ChainSource = "relay",
    onTimeout?: () => void,
): Promise<ChainResult<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<ChainResult<T>>((resolve) => {
        timer = setTimeout(() => {
            onTimeout?.()
            resolve({ ok: false, error: timeoutError(ms, source) })
        }, ms)
    })
    const guarded = p.catch(
        (e: unknown): ChainResult<T> => ({
            ok: false,
            error: { code: "NETWORK", message: e instanceof Error ? e.message : "request failed", source },
        }),
    )
    try {
        return await Promise.race([guarded, timeout])
    } finally {
        clearTimeout(timer)
    }
}

/*
 * 1 つの読み先の呼び出しごとの時間の箱。WoC では順番待ちと待ち直しも含む。
 * 時間が来たら AbortSignal で止め、捨てた読み取りが次を遅らせないようにする
 */
export class TimeoutReader implements ChainReader {
    constructor(
        private readonly inner: AbortableChainReader,
        readonly timeoutMs: number = NETWORK_STAGE_TIMEOUT_MS,
        private readonly source: ChainSource = "relay",
    ) {}

    private boxed<T>(call: (opts: ReadOptions) => Promise<ChainResult<T>>): Promise<ChainResult<T>> {
        const ctrl = new AbortController()
        let p: Promise<ChainResult<T>>
        try {
            p = call({ signal: ctrl.signal })
        } catch (e) {
            p = Promise.reject(e)
        }
        return withChainTimeout(p, this.timeoutMs, this.source, () => ctrl.abort())
    }

    getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        return this.boxed((o) => this.inner.getTx(txid, o))
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        return this.boxed((o) => this.inner.getSpent(txid, vout, o))
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        return this.boxed((o) => this.inner.getTxStatus(txid, o))
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        return this.boxed((o) => this.inner.getProof(txid, blockHashHint, o))
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        return this.boxed((o) => this.inner.getHeader(hash, o))
    }
}

/* 代わりの読み先が答えたときに onServed を呼ぶ */
class ServedTracker implements ChainReader {
    constructor(
        private readonly inner: ChainReader,
        private readonly onServed: (method: keyof ChainReader) => void,
    ) {}

    private async track<T>(method: keyof ChainReader, p: Promise<ChainResult<T>>): Promise<ChainResult<T>> {
        const r = await p
        if (r.ok) this.onServed(method)
        return r
    }

    getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        return this.track("getTx", this.inner.getTx(txid))
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        return this.track("getSpent", this.inner.getSpent(txid, vout))
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        return this.track("getTxStatus", this.inner.getTxStatus(txid))
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        return this.track("getProof", this.inner.getProof(txid, blockHashHint))
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        return this.track("getHeader", this.inner.getHeader(hash))
    }
}

export interface ContractReaderOptions {
    /* ビルド時のネットワーク。モックでは代わりに読まない */
    readonly network: BesignNetwork
    /* WoC が実際に答えたときだけ呼ぶ（帯を出す） */
    readonly onFallback?: (method: keyof ChainReader, cause: ChainError) => void
    readonly relayTimeoutMs?: number
    readonly wocTimeoutMs?: number
}

/*
 * /c の読み取り（§7.5）。リレーを先に読み、NETWORK、TIMEOUT、5xx、429 のあとは WoC に代える。
 * fallbackUsed は、この判定で WoC が 1 回でも答えたら true。budgetMs は 1 回の呼び出しにかかり得る最長
 */
export class ContractReader implements ChainReader {
    private served = false
    private readonly reader: FallbackChainReader
    readonly budgetMs: number

    constructor(relay: AbortableChainReader, woc: AbortableChainReader | null, opts: ContractReaderOptions) {
        const relayMs = opts.relayTimeoutMs ?? NETWORK_STAGE_TIMEOUT_MS
        const wocMs = opts.wocTimeoutMs ?? NETWORK_STAGE_TIMEOUT_MS
        const causes = new Map<keyof ChainReader, ChainError>()
        const fallback =
            woc === null
                ? null
                : new ServedTracker(new TimeoutReader(woc, wocMs, "woc"), (method) => {
                      this.served = true
                      const cause = causes.get(method) ?? {
                          code: "NETWORK",
                          message: "relay unavailable",
                          source: "relay",
                      }
                      opts.onFallback?.(method, cause)
                  })
        this.reader = new FallbackChainReader(new TimeoutReader(relay, relayMs, "relay"), fallback, {
            network: opts.network,
            onFallback: (method, cause) => {
                causes.set(method, cause)
            },
        })
        this.budgetMs = relayMs + (fallback !== null && opts.network !== "mock" ? wocMs : 0) + STAGE_GUARD_MARGIN_MS
    }

    get fallbackUsed(): boolean {
        return this.served
    }

    getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        return this.reader.getTx(txid)
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        return this.reader.getSpent(txid, vout)
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        return this.reader.getTxStatus(txid)
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        return this.reader.getProof(txid, blockHashHint)
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        return this.reader.getHeader(hash)
    }
}

export function readerBudgetMs(reader: ChainReader): number | null {
    const b = (reader as { budgetMs?: unknown }).budgetMs
    return typeof b === "number" && Number.isFinite(b) && b > 0 ? b : null
}
