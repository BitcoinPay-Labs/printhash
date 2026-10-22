// リレーの API エラー（SPEC §7.1）。コードと HTTP ステータスの対応、エラー JSON の形

export const ErrorCode = {
    BadShape: "BAD_SHAPE",
    TooLarge: "TOO_LARGE",
    ScriptFailed: "SCRIPT_FAILED",
    NotFound: "NOT_FOUND",
    Conflict: "CONFLICT",
    ReservationInvalid: "RESERVATION_INVALID",
    RateLimited: "RATE_LIMITED",
    NoFunds: "NO_FUNDS",
    BroadcastFailed: "BROADCAST_FAILED",
    Upstream: "UPSTREAM",
} as const

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode]

export const ERROR_CODES: readonly ErrorCode[] = Object.values(ErrorCode)

export function isErrorCode(v: unknown): v is ErrorCode {
    return typeof v === "string" && (ERROR_CODES as readonly string[]).includes(v)
}

/** コードごとの既定の HTTP ステータス。UPSTREAM は上流のタイムアウトのときだけ 504 にする */
export function defaultStatus(code: ErrorCode): number {
    switch (code) {
        case ErrorCode.BadShape:
        case ErrorCode.TooLarge:
        case ErrorCode.ScriptFailed:
            return 400
        case ErrorCode.NotFound:
            return 404
        case ErrorCode.Conflict:
        case ErrorCode.ReservationInvalid:
            return 409
        case ErrorCode.RateLimited:
            return 429
        case ErrorCode.NoFunds:
            return 503
        case ErrorCode.BroadcastFailed:
        case ErrorCode.Upstream:
            return 502
    }
}

export interface ErrorBody {
    readonly error: {
        readonly code: ErrorCode
        readonly message: string
        readonly spendingTxid?: string
    }
}

export class RelayError extends Error {
    readonly code: ErrorCode
    readonly spendingTxid: string | undefined
    readonly httpStatus: number | undefined

    constructor(code: ErrorCode, message: string, opts: { spendingTxid?: string; httpStatus?: number } = {}) {
        super(message)
        this.name = "RelayError"
        this.code = code
        this.spendingTxid = opts.spendingTxid || undefined
        this.httpStatus = opts.httpStatus
    }

    get status(): number {
        return this.httpStatus ?? defaultStatus(this.code)
    }

    toJSON(): ErrorBody {
        return errorBody(this.code, this.message, this.spendingTxid)
    }

    override toString(): string {
        return this.spendingTxid
            ? `${this.code}: ${this.message} (spendingTxid=${this.spendingTxid})`
            : `${this.code}: ${this.message}`
    }
}

export function relayError(code: ErrorCode, message: string): RelayError {
    return new RelayError(code, message)
}

/** CONFLICT は spendingTxid を付ける。空なら付けない */
export function conflictWith(spendingTxid: string, message: string): RelayError {
    return new RelayError(ErrorCode.Conflict, message, { spendingTxid })
}

export function upstreamTimeout(message: string): RelayError {
    return new RelayError(ErrorCode.Upstream, message, { httpStatus: 504 })
}

export function errorBody(code: ErrorCode, message: string, spendingTxid?: string): ErrorBody {
    return spendingTxid ? { error: { code, message, spendingTxid } } : { error: { code, message } }
}

export function isRelayError(e: unknown): e is RelayError {
    return e instanceof RelayError
}
