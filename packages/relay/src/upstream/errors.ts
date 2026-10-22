// 上流（WhatsOnChain・ARC）の失敗の分類

export type UpstreamErrorKind = "transport" | "timeout" | "rate_limited" | "status" | "decode"

export class UpstreamError extends Error {
    readonly kind: UpstreamErrorKind
    readonly status: number

    constructor(kind: UpstreamErrorKind, msg: string, status = 0) {
        super(describe(kind, msg, status))
        this.name = "UpstreamError"
        this.kind = kind
        this.status = status
    }
}

function describe(kind: UpstreamErrorKind, msg: string, status: number): string {
    switch (kind) {
        case "timeout":
            return `upstream timeout: ${msg}`
        case "rate_limited":
            return msg ? `upstream rate limited: ${msg}` : "upstream rate limited"
        case "status":
            return `upstream HTTP ${status}: ${msg}`
        case "decode":
            return `upstream returned an invalid body: ${msg}`
        default:
            return `upstream transport error: ${msg}`
    }
}

/** SPEC §7.2.2 で NOT_FOUND に対応づける上流の答え */
export class NotFoundError extends Error {
    constructor() {
        super("not found")
        this.name = "NotFoundError"
    }
}

export function isNotFound(e: unknown): e is NotFoundError {
    return e instanceof NotFoundError
}

export function isTimeout(e: unknown): boolean {
    return e instanceof UpstreamError && e.kind === "timeout"
}

/** fetch の例外を分類する。中断（期限切れを含む）はタイムアウトとして扱う（Go の context.Canceled と同じ） */
export function transportError(e: unknown): UpstreamError {
    if (e instanceof UpstreamError) return e
    const name = e instanceof Error || e instanceof DOMException ? e.name : ""
    const msg = e instanceof Error ? e.message : String(e)
    if (name === "AbortError" || name === "TimeoutError") return new UpstreamError("timeout", msg || name)
    return new UpstreamError("transport", msg)
}

export function truncate(s: string, n: number): string {
    const t = s.trim()
    return t.length > n ? t.slice(0, n) : t
}
