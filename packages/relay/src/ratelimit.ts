// クライアントの識別と、SPEC §7.2 の 1 時間の枠、キャッシュ外の読み取りの枠。
// IP は HMAC(インスタンスごとの乱数鍵, IP) でしか持たない（IPv6 は /64 にまとめる）。鍵はメモリにだけ置く

import { hmacSha256, toHex } from "@printhash/bsc"
import type { Clock, Random } from "./util"

export type LimitClass = "write" | "response" | "read"

export interface Limits {
    readonly windowMs: number
    /** reserve + contracts（1 時間に 20） */
    readonly writePerHour: number
    /** responses（1 時間に 40） */
    readonly respPerHour: number
    /** 資金を付けた Tx の合計サイズ（1 時間に 2 MiB） */
    readonly fundedBytesPerHour: number
    /** キャッシュ外の読み取り（拡張）。0 以下で無効 */
    readonly readPerMinute: number
}

export const DEFAULT_LIMITS: Limits = {
    windowMs: 3_600_000,
    writePerHour: 20,
    respPerHour: 40,
    fundedBytesPerHour: 2 * 1024 * 1024,
    readPerMinute: 60,
}

/** WOC_RPS に比例させる（1 クライアントで WoC の予算の 3 分の 1 まで）。最小 60 */
export function readPerMinuteFor(wocRps: number): number {
    const v = Math.ceil(wocRps * 20)
    if (v > DEFAULT_LIMITS.readPerMinute) return Math.min(v, 0x7fffffff)
    return DEFAULT_LIMITS.readPerMinute
}

// ---- IP

function parseIPv4(s: string): Uint8Array | null {
    const parts = s.split(".")
    if (parts.length !== 4) return null
    const out = new Uint8Array(4)
    for (let i = 0; i < 4; i++) {
        const p = parts[i]!
        if (!/^\d{1,3}$/.test(p) || (p.length > 1 && p.startsWith("0"))) return null
        const n = Number(p)
        if (n > 255) return null
        out[i] = n
    }
    return out
}

function parseIPv6(s0: string): Uint8Array | null {
    let s = s0
    const pct = s.indexOf("%")
    if (pct >= 0) s = s.slice(0, pct)
    if (s.length < 2 || !/^[0-9a-fA-F:.]+$/.test(s)) return null
    let tail: Uint8Array | null = null
    const lastColon = s.lastIndexOf(":")
    if (s.slice(lastColon + 1).includes(".")) {
        tail = parseIPv4(s.slice(lastColon + 1))
        if (tail === null) return null
        s = `${s.slice(0, lastColon + 1)}0:0`
    }
    const dbl = s.split("::")
    if (dbl.length > 2) return null
    const groups = (x: string): string[] | null => {
        if (x === "") return []
        const g = x.split(":")
        return g.every((p) => /^[0-9a-fA-F]{1,4}$/.test(p)) ? g : null
    }
    const head = groups(dbl[0]!)
    const rest = dbl.length === 2 ? groups(dbl[1]!) : []
    if (head === null || rest === null) return null
    let words: string[]
    if (dbl.length === 2) {
        const fill = 8 - head.length - rest.length
        if (fill < 1) return null
        words = [...head, ...Array<string>(fill).fill("0"), ...rest]
    } else {
        words = head
    }
    if (words.length !== 8) return null
    const out = new Uint8Array(16)
    words.forEach((w, i) => {
        const n = Number.parseInt(w, 16)
        out[i * 2] = n >>> 8
        out[i * 2 + 1] = n & 0xff
    })
    if (tail !== null) out.set(tail, 12)
    return out
}

const MAPPED_PREFIX = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff)

function isMapped(b: Uint8Array): boolean {
    for (let i = 0; i < 12; i++) if (b[i] !== MAPPED_PREFIX[i]) return false
    return true
}

/** 16 バイト表現（IPv4 は ::ffff:a.b.c.d）。解析できなければ null */
export function parseIp(s0: string): Uint8Array | null {
    let s = s0.trim()
    if (s === "") return null
    if (s.startsWith("[")) {
        const end = s.indexOf("]")
        if (end < 0) return null
        s = s.slice(1, end)
    } else if (s.includes(".") && s.split(":").length === 2) {
        // a.b.c.d:port
        s = s.slice(0, s.indexOf(":"))
    }
    const v4 = parseIPv4(s)
    if (v4 !== null) {
        const out = new Uint8Array(16)
        out.set(MAPPED_PREFIX, 0)
        out.set(v4, 12)
        return out
    }
    return parseIPv6(s)
}

/** IPv6 を /64 の先頭アドレスにまとめる。IPv4（と IPv4 射影）はそのまま */
export function aggregate(addr16: Uint8Array): Uint8Array {
    if (isMapped(addr16)) return addr16.slice()
    const out = addr16.slice()
    out.fill(0, 8)
    return out
}

const UNSPECIFIED_V4 = (() => {
    const b = new Uint8Array(16)
    b.set(MAPPED_PREFIX, 0)
    return b
})()

export class Identifier {
    private readonly key: Uint8Array

    constructor(random: Random) {
        this.key = random(32)
    }

    /** hex(HMAC-SHA256(インスタンスの鍵, addr16))。生の IP はこの関数の外に出ない */
    keyOf(addr16: Uint8Array): string {
        return toHex(hmacSha256(this.key, addr16))
    }

    /** CF-Connecting-IP の値からキーを作る。読めなければ 0.0.0.0 として扱う */
    keyForIp(ip: string | null | undefined): string {
        const a = ip ? parseIp(ip) : null
        return this.keyOf(aggregate(a ?? UNSPECIFIED_V4))
    }
}

// ---- windows

interface Event {
    readonly at: number
    readonly n: number
}

interface Bucket {
    writes: Event[]
    resps: Event[]
    bytes: Event[]
    readInit: boolean
    readTokens: number
    readLast: number
}

function prune(ev: Event[], cut: number): Event[] {
    let i = 0
    while (i < ev.length && ev[i]!.at <= cut) i++
    return i === 0 ? ev : ev.slice(i)
}

export class Limiter {
    readonly limits: Limits
    private readonly clients = new Map<string, Bucket>()
    private readonly now: Clock

    constructor(limits: Limits, now: Clock) {
        this.limits = limits
        this.now = now
    }

    private get(key: string, now: number): Bucket {
        let b = this.clients.get(key)
        if (!b) {
            b = { writes: [], resps: [], bytes: [], readInit: false, readTokens: 0, readLast: 0 }
            this.clients.set(key, b)
        }
        const cut = now - this.limits.windowMs
        b.writes = prune(b.writes, cut)
        b.resps = prune(b.resps, cut)
        b.bytes = prune(b.bytes, cut)
        return b
    }

    private readLevel(b: Bucket, now: number): number {
        const cap = this.limits.readPerMinute
        if (!b.readInit) {
            b.readInit = true
            b.readTokens = cap
            b.readLast = now
            return b.readTokens
        }
        const el = now - b.readLast
        if (el > 0) {
            b.readTokens = Math.min(cap, b.readTokens + (el / 60_000) * cap)
            b.readLast = now
        }
        return b.readTokens
    }

    /** 1 件記録して枠内かを返す。断った要求は記録しない */
    allow(key: string, c: LimitClass): boolean {
        const now = this.now()
        const b = this.get(key, now)
        switch (c) {
            case "write":
                if (b.writes.length >= this.limits.writePerHour) return false
                b.writes.push({ at: now, n: 1 })
                return true
            case "response":
                if (b.resps.length >= this.limits.respPerHour) return false
                b.resps.push({ at: now, n: 1 })
                return true
            case "read":
                if (this.limits.readPerMinute <= 0) return true
                if (this.readLevel(b, now) < 1) return false
                b.readTokens--
                return true
        }
    }

    /** 資金を付けるバイト数を検査して記録する */
    takeBytes(key: string, n: number): boolean {
        const now = this.now()
        const b = this.get(key, now)
        const sum = b.bytes.reduce((s, e) => s + e.n, 0)
        if (sum + n > this.limits.fundedBytesPerHour) return false
        b.bytes.push({ at: now, n })
        return true
    }

    /** 署名する前に中止した分を戻す */
    returnBytes(key: string, n: number): void {
        const b = this.clients.get(key)
        if (!b) return
        for (let i = b.bytes.length - 1; i >= 0; i--) {
            if (b.bytes[i]!.n === n) {
                b.bytes.splice(i, 1)
                return
            }
        }
    }

    /** 枠が空のクライアントを忘れる */
    sweep(): void {
        const now = this.now()
        for (const [k] of this.clients) {
            const b = this.get(k, now)
            const readIdle = !b.readInit || this.readLevel(b, now) >= this.limits.readPerMinute
            if (b.writes.length === 0 && b.resps.length === 0 && b.bytes.length === 0 && readIdle)
                this.clients.delete(k)
        }
    }

    get size(): number {
        return this.clients.size
    }
}
