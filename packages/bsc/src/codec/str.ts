// SPEC §3.1 str rules: fatal UTF-8, no Unicode normalisation, BOM preserved,
// "N characters" = Unicode scalar values, forbidden characters.

import type { ByteReader, ByteWriter } from "./bytes"
import { DecodeFailure } from "./result"
import { readUv, writeUv } from "./varint"

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()

/**
 * Forbidden characters (SPEC §3.1): U+0000–001F, U+007F–009F, U+2028, U+2029,
 * U+202A–202E, U+2066–2069.
 */
export function isForbiddenCodePoint(cp: number): boolean {
    return (
        cp <= 0x1f ||
        (cp >= 0x7f && cp <= 0x9f) ||
        cp === 0x2028 ||
        cp === 0x2029 ||
        (cp >= 0x202a && cp <= 0x202e) ||
        (cp >= 0x2066 && cp <= 0x2069)
    )
}

/** True iff the JS string has no unpaired surrogates (i.e. is a sequence of Unicode scalar values). */
export function isWellFormedUnicode(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        if (c >= 0xd800 && c <= 0xdbff) {
            const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
            if (d >= 0xdc00 && d <= 0xdfff) {
                i++
                continue
            }
            return false
        }
        if (c >= 0xdc00 && c <= 0xdfff) return false
    }
    return true
}

/** First forbidden code point in `s`, or -1. */
export function findForbiddenChar(s: string): number {
    for (const ch of s) {
        const cp = ch.codePointAt(0)!
        if (isForbiddenCodePoint(cp)) return cp
    }
    return -1
}

/** Number of Unicode scalar values (JS `[...s].length`). */
export function charCount(s: string): number {
    let n = 0
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            const d = s.charCodeAt(i + 1)
            if (d >= 0xdc00 && d <= 0xdfff) i++
        }
        n++
    }
    return n
}

/**
 * Check a string against the §3.1 rules: well-formed Unicode, no forbidden
 * characters, `min..max` characters. Returns a diagnostic or null.
 */
export function checkStr(s: unknown, min: number, max: number): string | null {
    if (typeof s !== "string") return "not a string"
    if (!isWellFormedUnicode(s)) return "contains an unpaired surrogate"
    const bad = findForbiddenChar(s)
    if (bad >= 0) return `contains forbidden character U+${bad.toString(16).toUpperCase().padStart(4, "0")}`
    const n = charCount(s)
    if (n < min || n > max) return `length ${n} characters, allowed ${min}..${max}`
    return null
}

/**
 * Sanitizer for PDF extraction and UI input (SPEC §3.1): TAB, U+0085, U+2028,
 * U+2029 → U+0020; all other forbidden characters are removed. Unpaired
 * surrogates (not encodable as UTF-8) are replaced by U+FFFD. No Unicode
 * normalisation is applied.
 */
export function sanitizeText(s: string): string {
    let out = ""
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        if (c >= 0xd800 && c <= 0xdbff) {
            const d = i + 1 < s.length ? s.charCodeAt(i + 1) : 0
            if (d >= 0xdc00 && d <= 0xdfff) {
                out += s[i]! + s[i + 1]!
                i++
            } else {
                out += "�"
            }
            continue
        }
        if (c >= 0xdc00 && c <= 0xdfff) {
            out += "�"
            continue
        }
        if (c === 0x09 || c === 0x85 || c === 0x2028 || c === 0x2029) {
            out += " "
            continue
        }
        if (isForbiddenCodePoint(c)) continue
        out += s[i]!
    }
    return out
}

/** UTF-8 encode a well-formed string. Throws on unpaired surrogates (programming error). */
export function utf8Encode(s: string): Uint8Array {
    if (!isWellFormedUnicode(s)) throw new RangeError("string contains an unpaired surrogate")
    return encoder.encode(s)
}

/** Fatal UTF-8 decode (no BOM stripping). Returns null on invalid UTF-8. */
export function utf8Decode(bytes: Uint8Array): string | null {
    try {
        return decoder.decode(bytes)
    } catch {
        return null
    }
}

/** Write `uv(byteLength) || UTF-8`. The caller validates the character rules first. */
export function writeStr(w: ByteWriter, s: string): void {
    const b = utf8Encode(s)
    writeUv(w, b.length)
    w.bytes(b)
}

/** Read a `str` field: fatal UTF-8, forbidden chars and `min..max` characters checked. */
export function readStr(r: ByteReader, path: string, min: number, max: number): string {
    const len = readUv(r, `${path}.len`)
    const raw = r.view(len, path)
    return decodeStrBytes(raw, path, min, max)
}

/** Decode and check UTF-8 bytes that form a str value (throws DecodeFailure('CHARS')). */
export function decodeStrBytes(raw: Uint8Array, path: string, min: number, max: number): string {
    const s = utf8Decode(raw)
    if (s === null) throw new DecodeFailure("CHARS", path, "invalid UTF-8")
    const problem = checkStr(s, min, max)
    if (problem !== null) throw new DecodeFailure("CHARS", path, problem)
    return s
}
