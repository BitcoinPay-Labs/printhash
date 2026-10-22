// Byte utilities: hex, concatenation, comparison, base64, and a bounded reader/writer.

import { DecodeFailure } from "./result"

const HEX_CHARS = "0123456789abcdef"

/** Lower-case, zero-padded hex without separators (SPEC §2 `hex(x)`). */
export function toHex(bytes: Uint8Array): string {
    let s = ""
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i]!
        s += HEX_CHARS[b >> 4]! + HEX_CHARS[b & 15]!
    }
    return s
}

/** Strict hex decoding (even length, [0-9a-fA-F] only). Returns null on malformed input. */
export function fromHex(hex: string): Uint8Array | null {
    if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null
    const out = new Uint8Array(hex.length / 2)
    for (let i = 0; i < out.length; i++) {
        out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    }
    return out
}

export function concatBytes(...parts: ReadonlyArray<Uint8Array>): Uint8Array {
    let len = 0
    for (const p of parts) len += p.length
    const out = new Uint8Array(len)
    let off = 0
    for (const p of parts) {
        out.set(p, off)
        off += p.length
    }
    return out
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
}

/** Constant-time comparison for secrets of equal public length. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false
    let d = 0
    for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!
    return d === 0
}

/** Lexicographic byte comparison (memcmp semantics, shorter prefix sorts first). */
export function compareBytes(a: Uint8Array, b: Uint8Array): number {
    const n = Math.min(a.length, b.length)
    for (let i = 0; i < n; i++) {
        const d = a[i]! - b[i]!
        if (d !== 0) return d < 0 ? -1 : 1
    }
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1
}

export function isAllZero(a: Uint8Array): boolean {
    for (let i = 0; i < a.length; i++) if (a[i] !== 0) return false
    return true
}

export function asciiBytes(s: string): Uint8Array {
    const out = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        if (c > 0x7f) throw new Error("asciiBytes: non-ASCII input")
        out[i] = c
    }
    return out
}

/** Reverse a byte array (txid internal order <-> display order). */
export function reverseBytes(a: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length)
    for (let i = 0; i < a.length; i++) out[i] = a[a.length - 1 - i]!
    return out
}

/** Display-order txid hex (64 chars, any case, no whitespace) → 32 bytes internal order. */
export function txidHexToInternal(hex: string): Uint8Array | null {
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null
    const b = fromHex(hex)
    return b === null ? null : reverseBytes(b)
}

/** 32 bytes internal order → lower-case display-order txid hex. */
export function txidInternalToHex(txid: Uint8Array): string {
    if (txid.length !== 32) throw new Error("txid must be 32 bytes")
    return toHex(reverseBytes(txid))
}

// ---------------------------------------------------------------------------
// Base64 (RFC 4648 §4, with padding). Strict decoding.

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

export function toBase64(bytes: Uint8Array): string {
    let s = ""
    let i = 0
    for (; i + 2 < bytes.length; i += 3) {
        const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
        s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!
    }
    const rem = bytes.length - i
    if (rem === 1) {
        const n = bytes[i]! << 16
        s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + "=="
    } else if (rem === 2) {
        const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8)
        s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + "="
    }
    return s
}

/** Strict canonical base64 decoding; returns null on any malformation. */
export function fromBase64(s: string): Uint8Array | null {
    if (s.length % 4 !== 0) return null
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null
    const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0
    const outLen = (s.length / 4) * 3 - pad
    const out = new Uint8Array(outLen)
    let o = 0
    for (let i = 0; i < s.length; i += 4) {
        const c0 = B64.indexOf(s[i]!)
        const c1 = B64.indexOf(s[i + 1]!)
        const c2 = s[i + 2] === "=" ? 0 : B64.indexOf(s[i + 2]!)
        const c3 = s[i + 3] === "=" ? 0 : B64.indexOf(s[i + 3]!)
        if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null
        const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
        if (o < outLen) out[o++] = (n >> 16) & 255
        if (o < outLen) out[o++] = (n >> 8) & 255
        if (o < outLen) out[o++] = n & 255
    }
    // Canonical: re-encoding must give the same string (rejects non-zero pad bits).
    return toBase64(out) === s ? out : null
}

// ---------------------------------------------------------------------------
// Growable writer.

export class ByteWriter {
    private buf: Uint8Array
    private len = 0

    constructor(initialCapacity = 256) {
        this.buf = new Uint8Array(Math.max(16, initialCapacity))
    }

    get length(): number {
        return this.len
    }

    private ensure(extra: number): void {
        const need = this.len + extra
        if (need <= this.buf.length) return
        let cap = this.buf.length * 2
        while (cap < need) cap *= 2
        const nb = new Uint8Array(cap)
        nb.set(this.buf.subarray(0, this.len))
        this.buf = nb
    }

    u8(v: number): this {
        if (!Number.isInteger(v) || v < 0 || v > 255) throw new RangeError(`u8 out of range: ${v}`)
        this.ensure(1)
        this.buf[this.len++] = v
        return this
    }

    u32le(v: number): this {
        if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`u32 out of range: ${v}`)
        this.ensure(4)
        this.buf[this.len++] = v & 255
        this.buf[this.len++] = (v >>> 8) & 255
        this.buf[this.len++] = (v >>> 16) & 255
        this.buf[this.len++] = (v >>> 24) & 255
        return this
    }

    bytes(b: Uint8Array): this {
        this.ensure(b.length)
        this.buf.set(b, this.len)
        this.len += b.length
        return this
    }

    /** Copy of the written bytes. */
    toBytes(): Uint8Array {
        return this.buf.slice(0, this.len)
    }
}

// ---------------------------------------------------------------------------
// Bounded reader. All failures throw DecodeFailure('FRAME', …) which the
// public decoders convert into results.

export class ByteReader {
    readonly data: Uint8Array
    private pos: number
    private readonly end: number

    constructor(data: Uint8Array, start = 0, end = data.length) {
        this.data = data
        this.pos = start
        this.end = end
    }

    get offset(): number {
        return this.pos
    }

    get remaining(): number {
        return this.end - this.pos
    }

    eof(): boolean {
        return this.pos === this.end
    }

    fail(message: string, path?: string): never {
        throw new DecodeFailure("FRAME", path ?? `bytes@${this.pos}`, message)
    }

    u8(path?: string): number {
        if (this.pos >= this.end) this.fail("unexpected end of data", path)
        return this.data[this.pos++]!
    }

    u32le(path?: string): number {
        if (this.remaining < 4) this.fail("unexpected end of data", path)
        const d = this.data
        const p = this.pos
        this.pos += 4
        return (d[p]! | (d[p + 1]! << 8) | (d[p + 2]! << 16)) + d[p + 3]! * 0x1000000
    }

    /** Returns a copy of the next n bytes. */
    bytes(n: number, path?: string): Uint8Array {
        if (!Number.isSafeInteger(n) || n < 0 || n > this.remaining)
            this.fail(`length ${n} exceeds remaining ${this.remaining}`, path)
        const out = this.data.slice(this.pos, this.pos + n)
        this.pos += n
        return out
    }

    /** Returns a view (no copy) of the next n bytes. */
    view(n: number, path?: string): Uint8Array {
        if (!Number.isSafeInteger(n) || n < 0 || n > this.remaining)
            this.fail(`length ${n} exceeds remaining ${this.remaining}`, path)
        const out = this.data.subarray(this.pos, this.pos + n)
        this.pos += n
        return out
    }

    /** A sub-reader over the next n bytes; this reader skips past them. */
    sub(n: number, path?: string): ByteReader {
        if (!Number.isSafeInteger(n) || n < 0 || n > this.remaining)
            this.fail(`length ${n} exceeds remaining ${this.remaining}`, path)
        const r = new ByteReader(this.data, this.pos, this.pos + n)
        this.pos += n
        return r
    }

    expectEnd(path?: string): void {
        if (this.pos !== this.end) this.fail(`${this.end - this.pos} unexpected trailing byte(s)`, path)
    }
}
