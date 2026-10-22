// 小さな道具。時計、乱数、待ち、出力点の文字列、キーごとの直列化

import { fromHex, randomBytes, reverseBytes, toHex } from "@printhash/bsc"

/** UNIX ミリ秒を返す時計。テストで差し替える */
export type Clock = () => number

/** n バイトの CSPRNG。テストで差し替える */
export type Random = (n: number) => Uint8Array

export const systemClock: Clock = () => Date.now()
export const systemRandom: Random = (n) => randomBytes(n)

export function randomId(random: Random): string {
    return toHex(random(16))
}

const HEX64 = /^[0-9a-f]{64}$/i

export function isHex64(s: unknown): s is string {
    return typeof s === "string" && HEX64.test(s)
}

/** "<表示順の txid>:<vout>" */
export function outpointKey(txid: string, vout: number): string {
    return `${txid}:${vout}`
}

export interface Outpoint {
    /** 表示順・小文字 */
    readonly txid: string
    readonly vout: number
}

export function parseOutpoint(s: string): Outpoint | null {
    if (s.length < 66 || s[64] !== ":") return null
    const txid = s.slice(0, 64)
    if (!isHex64(txid)) return null
    const v = s.slice(65)
    if (!/^\d{1,10}$/.test(v)) return null
    const vout = Number(v)
    if (vout > 0xffffffff) return null
    return { txid: txid.toLowerCase(), vout }
}

/** 内部順 32 バイト → 表示順 hex */
export function displayTxid(internal: Uint8Array): string {
    return toHex(reverseBytes(internal))
}

/** 表示順 hex → 内部順 32 バイト */
export function internalTxid(display: string): Uint8Array {
    const b = fromHex(display)
    if (b === null || b.length !== 32) throw new RangeError("txid must be 64 hex characters")
    return reverseBytes(b)
}

export function hexOf(b: Uint8Array): string {
    return toHex(b)
}

export function bytesOfHex(s: string): Uint8Array {
    const b = fromHex(s)
    if (b === null) throw new RangeError("invalid hex")
    return b
}

/** signal が中断されたら止まる待ち */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new DOMException("aborted", "AbortError"))
            return
        }
        const t = setTimeout(
            () => {
                signal?.removeEventListener("abort", onAbort)
                resolve()
            },
            Math.max(0, ms),
        )
        const onAbort = (): void => {
            clearTimeout(t)
            reject(signal?.reason ?? new DOMException("aborted", "AbortError"))
        }
        signal?.addEventListener("abort", onAbort, { once: true })
    })
}

/** Go の context の代わり。中断と期限（UNIX ミリ秒）をまとめて渡す */
export interface Ctx {
    readonly signal?: AbortSignal
    readonly deadline?: number
}

export const background: Ctx = {}

/** ms 後に中断される子の Ctx。親の期限の方が早ければそれを使う */
export function withTimeout(parent: Ctx, ms: number, now: Clock): Ctx {
    const dl = now() + ms
    const deadline = parent.deadline !== undefined && parent.deadline < dl ? parent.deadline : dl
    const timer = AbortSignal.timeout(Math.max(0, deadline - now()))
    const signal = parent.signal ? AbortSignal.any([parent.signal, timer]) : timer
    return { signal, deadline }
}

/** 親の中断を引き継がない Ctx（Go の context.WithoutCancel） */
export function detached(_parent: Ctx): Ctx {
    return {}
}

/** キーごとに処理を直列にする（Go の keyedMutex）。await をまたいでも同じキーの処理は重ならない */
export class KeyedLock {
    private readonly tails = new Map<string, Promise<void>>()

    async lock(key: string): Promise<() => void> {
        const prev = this.tails.get(key) ?? Promise.resolve()
        let release!: () => void
        const mine = new Promise<void>((r) => {
            release = r
        })
        const tail = prev.then(() => mine)
        this.tails.set(key, tail)
        await prev
        let released = false
        return () => {
            if (released) return
            released = true
            release()
            if (this.tails.get(key) === tail) this.tails.delete(key)
        }
    }

    get size(): number {
        return this.tails.size
    }
}

export function shortErr(e: unknown): string {
    let s = e instanceof Error ? e.message : String(e)
    const i = s.indexOf("\n")
    if (i >= 0) s = s.slice(0, i)
    return s.length > 200 ? s.slice(0, 200) : s
}

/** UTC のその日の 0 時（UNIX ミリ秒） */
export function utcDayStart(ms: number): number {
    const d = new Date(ms)
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}
