// WhatsOnChain の呼び出しを 1 つの予算（WOC_RPS）で絞るトークンバケット（SPEC §7.2.2）。
// 2 つの優先度を持ち、待ちの上限を超える予約は即座に断る（トークンを消費しない）

import { type Clock, type Ctx, sleep } from "../util"
import { UpstreamError } from "./errors"

export type Priority = "internal" | "read"

/** 優先度ごとに先へ予約してよい時間 */
export const READ_MAX_WAIT_MS = 5_000
export const INTERNAL_MAX_WAIT_MS = 30_000

export function budgetExhausted(): UpstreamError {
    return new UpstreamError("rate_limited", "local WhatsOnChain request budget exhausted")
}

export function budgetDeadline(): UpstreamError {
    return new UpstreamError("timeout", "waiting for the WhatsOnChain request budget would exceed the deadline")
}

export type Sleeper = (ms: number, signal?: AbortSignal) => Promise<void>

export class TokenBucket {
    readonly rate: number
    readonly burst: number
    private tokens: number
    private last: number
    private readonly now: Clock
    private readonly sleeper: Sleeper
    private readonly maxWait: Record<Priority, number> = { internal: INTERNAL_MAX_WAIT_MS, read: READ_MAX_WAIT_MS }

    constructor(rps: number, now: Clock, sleeper: Sleeper = sleep) {
        this.rate = rps
        this.burst = Math.max(1, Math.ceil(rps))
        this.tokens = this.burst
        this.now = now
        this.last = now()
        this.sleeper = sleeper
    }

    private refill(): void {
        const t = this.now()
        const elapsed = (t - this.last) / 1000
        if (elapsed > 0) {
            this.tokens = Math.min(this.burst, this.tokens + elapsed * this.rate)
            this.last = t
        }
    }

    /** トークンを 1 つ取り、使ってよいまでの待ち（ミリ秒）を返す。上限や期限を超えるなら何も取らずに投げる */
    reserve(p: Priority, deadline?: number): number {
        this.refill()
        const t = this.tokens - 1
        const d = t < 0 ? (-t / this.rate) * 1000 : 0
        if (d > this.maxWait[p]) throw budgetExhausted()
        if (deadline !== undefined && d > 0 && d >= deadline - this.now()) throw budgetDeadline()
        this.tokens = t
        return d
    }

    /** 使わなかった予約を返す */
    refund(): void {
        this.refill()
        this.tokens = Math.min(this.burst, this.tokens + 1)
    }

    /** 自分の番まで待つ。待つ間に ctx が終われば予約を返す */
    async wait(ctx: Ctx, p: Priority): Promise<void> {
        if (ctx.signal?.aborted) throw ctx.signal.reason ?? new DOMException("aborted", "AbortError")
        const d = this.reserve(p, ctx.deadline)
        if (d <= 0) return
        try {
            await this.sleeper(d, ctx.signal)
        } catch (e) {
            this.refund()
            throw e
        }
    }

    /** テスト用 */
    get level(): number {
        this.refill()
        return this.tokens
    }
}
