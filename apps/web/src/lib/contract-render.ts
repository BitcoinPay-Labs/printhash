/*
 * フォントの読み込みと、RenderInput から PDF を作る（SPEC §8.3、§9.2）。
 * 重い部分（pdf-lib、fontkit）は使うときに読み込む。同梱のフォントはタブで 1 回だけ 20 秒の制限で取り、SHA-256 を照合する。
 * 失敗したら覚えた結果を捨て、次の呼び出しで取り直す
 */
import type { RenderInput } from "@printhash/bsc"
import type { VerifiedFont } from "@printhash/pdf"

export const STAGE_TIMEOUT_MS = 20_000

export class StageTimeoutError extends Error {
    constructor(message = "stage timed out") {
        super(message)
        this.name = "StageTimeoutError"
    }
}

export function withTimeout<T>(p: Promise<T>, ms: number = STAGE_TIMEOUT_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StageTimeoutError()), ms)
    })
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

export class FontFetchError extends Error {
    constructor(message = "font download failed") {
        super(message)
        this.name = "FontFetchError"
    }
}

let fontPromise: Promise<VerifiedFont> | null = null

/* 照合済みの同梱フォント。/c では Tx1 の取得と並べて始める（§8.3） */
export function getBundledFont(): Promise<VerifiedFont> {
    if (fontPromise !== null) return fontPromise
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), STAGE_TIMEOUT_MS)
    const p = (async () => {
        const { loadBundledFont } = await import("@printhash/pdf")
        try {
            return await loadBundledFont({ signal: ctrl.signal })
        } catch (e) {
            if (ctrl.signal.aborted) throw new StageTimeoutError("font download timed out")
            if ((e as { name?: unknown } | null)?.name === "FontIntegrityError") throw e
            throw new FontFetchError()
        } finally {
            clearTimeout(timer)
        }
    })()
    fontPromise = p
    p.catch(() => {
        if (fontPromise === p) fontPromise = null
    })
    return p
}

export function prefetchBundledFont(): void {
    getBundledFont().catch(() => undefined)
}

/*
 * - timeout: 20 秒のネットワークの段（フォント）が切れた
 * - render-timeout: ワーカーの描画が時間切れになり、止めた
 * - cancelled: 呼び出し側が止めた
 */
export type ContractRenderErrorKind =
    | "timeout"
    | "render-timeout"
    | "cancelled"
    | "font"
    | "font-integrity"
    | "input"
    | "render"

export interface ContractRenderError {
    readonly kind: ContractRenderErrorKind
    /* kind が input のときの RenderInputError のコード */
    readonly code?: string
    readonly timeoutMs?: number
}

export function classifyRenderError(e: unknown): ContractRenderError {
    const name = (e as { name?: unknown } | null)?.name
    if (name === "StageTimeoutError") return { kind: "timeout" }
    if (name === "RenderTimeoutError") {
        const ms = (e as { timeoutMs?: unknown }).timeoutMs
        return typeof ms === "number" ? { kind: "render-timeout", timeoutMs: ms } : { kind: "render-timeout" }
    }
    if (name === "AbortError") return { kind: "cancelled" }
    if (name === "FontIntegrityError") return { kind: "font-integrity" }
    if (name === "RenderInputError") {
        const code = (e as { code?: unknown }).code
        return typeof code === "string" ? { kind: "input", code } : { kind: "input" }
    }
    if (name === "FontFetchError") return { kind: "font" }
    return { kind: "render" }
}

export interface RenderContractOptions {
    /* 止めるとワーカーを終わらせ、AbortError で失敗する */
    readonly signal?: AbortSignal
    /* ワーカーの描画の制限時間。0 は無制限（利用者が「それでも描画」を選んだとき） */
    readonly timeoutMs?: number
    /* 画面に出すときだけ、記録未確認の透かしを省く。ダウンロードには downloadablePdf を使う */
    readonly omitAwaitingBlockWatermark?: boolean
}

function workersAvailable(): boolean {
    return typeof (globalThis as { Worker?: unknown }).Worker === "function"
}

/*
 * RenderInput から決定的な PDF を作る。チェーン上のデータは信用しない（§10）ので、専用のワーカーで描画し、
 * 時間切れや中止ではワーカーごと止める。ワーカーを起こせないときだけ、同じ描画器をこのスレッドで動かす。
 * 動いたワーカーが落ちたときは、このスレッドで描き直さずエラーにする
 */
export async function renderContract(
    input: RenderInput,
    font?: VerifiedFont,
    opts: RenderContractOptions = {},
): Promise<Uint8Array> {
    const f = font ?? (await getBundledFont())
    if (opts.signal?.aborted) throw abortError()
    if (workersAvailable()) {
        const pdf = await import("@printhash/pdf")
        const RenderWorker = (await import("@printhash/pdf/render.worker?worker")).default
        let startFailed = false
        const createWorker = () => {
            try {
                return new RenderWorker() as unknown as ReturnType<typeof pdf.createRenderWorker>
            } catch (e) {
                startFailed = true
                throw e
            }
        }
        try {
            return await pdf.renderContractPdfInWorker(input, f, {
                createWorker,
                ...(opts.signal ? { signal: opts.signal } : {}),
                ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
                ...(opts.omitAwaitingBlockWatermark ? { omitAwaitingBlockWatermark: true } : {}),
            })
        } catch (e) {
            if (!startFailed) throw e
        }
    }
    const { renderContractPdf } = await import("@printhash/pdf")
    if (opts.signal?.aborted) throw abortError()
    return renderContractPdf(input, {
        font: f,
        ...(opts.omitAwaitingBlockWatermark ? { omitAwaitingBlockWatermark: true } : {}),
    })
}

/*
 * ダウンロードの PDF。記録を確かめられなかった締結（EXECUTED_UNCONFIRMED）だけは、画面では省いた透かしを付けて描き直す
 */
export async function downloadablePdf(
    input: RenderInput | null,
    screenPdf: Uint8Array | null,
): Promise<Uint8Array | null> {
    if (input === null) return screenPdf
    if (input.mode !== "EXECUTED_UNCONFIRMED") return screenPdf
    return renderContract(input)
}

function abortError(): Error {
    const e = new Error("render aborted")
    e.name = "AbortError"
    return e
}

export function resetFontCacheForTests(): void {
    fontPromise = null
}
