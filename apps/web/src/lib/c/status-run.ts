/*
 * /c の §6 の判定を 1 回する（SPEC §8.3）。取得 → 復号 → 検証の段を知らせ、ネットワークの呼び出しはすべて時間で区切る。
 * 外側の見張りは読み取り側の持ち時間の全体に合わせ、動いている WoC への切り替えを途中で切らない（§7.5）
 */
import {
    type BesignNetwork,
    type ChainReader,
    type ChainResult,
    type CrossCheckHeader,
    determineStatus,
    type HeaderInfo,
    type LocalTx,
    type SpentInfo,
    type SpvFetchResult,
    type StatusReport,
    type TscProof,
    type TxStatusInfo,
} from "@printhash/bsc"

import { NETWORK_STAGE_TIMEOUT_MS, readerBudgetMs, withChainTimeout } from "#lib/contract-reader.js"

export { NETWORK_STAGE_TIMEOUT_MS, TimeoutReader, withChainTimeout } from "#lib/contract-reader.js"

export type LoadStage = "fetch" | "decrypt" | "verify"

export class StagedReader implements ChainReader {
    private readonly timeoutMs: number

    constructor(
        private readonly inner: ChainReader,
        private readonly id: string,
        private readonly onStage: (stage: LoadStage) => void = () => undefined,
        timeoutMs?: number,
    ) {
        this.timeoutMs = timeoutMs ?? readerBudgetMs(inner) ?? NETWORK_STAGE_TIMEOUT_MS
    }

    get fallbackUsed(): boolean {
        return (this.inner as { fallbackUsed?: unknown }).fallbackUsed === true
    }

    async getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        const isTx1 = txid.toLowerCase() === this.id
        if (isTx1) this.onStage("fetch")
        const r = await withChainTimeout(this.inner.getTx(txid), this.timeoutMs)
        if (isTx1 && r.ok) this.onStage("decrypt")
        return r
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        this.onStage("verify")
        return withChainTimeout(this.inner.getSpent(txid, vout), this.timeoutMs)
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        return withChainTimeout(this.inner.getTxStatus(txid), this.timeoutMs)
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        return withChainTimeout(this.inner.getProof(txid, blockHashHint), this.timeoutMs)
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        return withChainTimeout(this.inner.getHeader(hash), this.timeoutMs)
    }
}

export type CrossCheck = (hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>

export function crossCheckWithTimeout(fn: CrossCheck | null, ms: number = NETWORK_STAGE_TIMEOUT_MS): CrossCheck | null {
    if (fn === null) return null
    return async (hash) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const timeout = new Promise<SpvFetchResult<CrossCheckHeader>>((resolve) => {
            timer = setTimeout(
                () => resolve({ ok: false, error: { code: "TIMEOUT", message: `no answer within ${ms} ms` } }),
                ms,
            )
        })
        try {
            return await Promise.race([
                fn(hash).catch(
                    (): SpvFetchResult<CrossCheckHeader> => ({
                        ok: false,
                        error: { code: "NETWORK", message: "request failed" },
                    }),
                ),
                timeout,
            ])
        } finally {
            clearTimeout(timer)
        }
    }
}

export function unavailableReport(id: string): StatusReport {
    return {
        status: "UNAVAILABLE",
        id,
        role: null,
        markerCheck: null,
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        warnings: [],
    }
}

export interface RunStatusInput {
    readonly id: string
    readonly priv: Parameters<typeof determineStatus>[0]["priv"]
    readonly reader: ChainReader
    readonly network: BesignNetwork
    readonly crossCheck: CrossCheck | null
    readonly localTx1?: LocalTx | null
    readonly localTx2?: LocalTx | null
    readonly onStage?: (stage: LoadStage) => void
    readonly now?: () => number
    readonly timeoutMs?: number
}

export async function runStatus(input: RunStatusInput): Promise<StatusReport> {
    const reader = new StagedReader(input.reader, input.id, input.onStage, input.timeoutMs)
    try {
        return await determineStatus({
            id: input.id,
            priv: input.priv,
            chain: reader,
            network: input.network,
            crossCheck: crossCheckWithTimeout(input.crossCheck, input.timeoutMs ?? NETWORK_STAGE_TIMEOUT_MS),
            localTx1: input.localTx1 ?? null,
            localTx2: input.localTx2 ?? null,
            ...(input.now ? { now: input.now } : {}),
        })
    } catch {
        return unavailableReport(input.id)
    }
}
