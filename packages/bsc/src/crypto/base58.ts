// Strict Base58 / Base58Check (Bitcoin alphabet). Implemented locally because
// @bsv/sdk's decoder silently accepts characters outside the alphabet.

import { sha256d } from "./hash"

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
const INDEX: Readonly<Record<string, number>> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]))

/** Strict Base58 decode; null on any character outside the alphabet or empty input. */
export function base58Decode(s: string): Uint8Array | null {
    if (s.length === 0 || s.length > 200) return null
    let n = 0n
    let zeros = 0
    let leading = true
    for (const c of s) {
        const v = INDEX[c]
        if (v === undefined) return null
        if (leading && v === 0) zeros++
        else leading = false
        n = n * 58n + BigInt(v)
    }
    const body: number[] = []
    while (n > 0n) {
        body.push(Number(n & 0xffn))
        n >>= 8n
    }
    const out = new Uint8Array(zeros + body.length)
    for (let i = 0; i < body.length; i++) out[zeros + i] = body[body.length - 1 - i]!
    return out
}

export function base58Encode(bytes: Uint8Array): string {
    let zeros = 0
    while (zeros < bytes.length && bytes[zeros] === 0) zeros++
    let n = 0n
    for (const b of bytes) n = (n << 8n) | BigInt(b)
    let s = ""
    while (n > 0n) {
        s = ALPHABET[Number(n % 58n)]! + s
        n /= 58n
    }
    return "1".repeat(zeros) + s
}

/** Base58Check decode: returns the payload (version byte(s) included) or null if malformed / bad checksum. */
export function base58CheckDecode(s: string): Uint8Array | null {
    const raw = base58Decode(s)
    if (raw === null || raw.length < 5) return null
    const payload = raw.subarray(0, raw.length - 4)
    const check = sha256d(payload)
    for (let i = 0; i < 4; i++) if (raw[raw.length - 4 + i] !== check[i]) return null
    return payload.slice()
}

export function base58CheckEncode(payload: Uint8Array): string {
    const check = sha256d(payload).subarray(0, 4)
    const all = new Uint8Array(payload.length + 4)
    all.set(payload, 0)
    all.set(check, payload.length)
    return base58Encode(all)
}
