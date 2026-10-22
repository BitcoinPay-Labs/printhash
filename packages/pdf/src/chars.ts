// Character rules of SPEC §3.1 and the quality-check character classes of §9.1.

/** SPEC §3.1 forbidden code points. */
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

/** Forbidden code points that sanitization replaces by U+0020 instead of deleting. */
function isReplacedBySpace(cp: number): boolean {
    return cp === 0x09 || cp === 0x85 || cp === 0x2028 || cp === 0x2029
}

/**
 * SPEC §3.1 sanitization: `\t`, U+0085, U+2028, U+2029 become U+0020, every other
 * forbidden code point is deleted. Lone UTF-16 surrogates (which cannot be encoded
 * as UTF-8) become U+FFFD, exactly what `TextEncoder` would emit, so the string
 * equals its own UTF-8 round trip.
 */
export function sanitizeText(input: string): string {
    let out = ""
    for (const ch of input) {
        const cp = ch.codePointAt(0) ?? 0
        if (cp >= 0xd800 && cp <= 0xdfff) {
            out += "�"
        } else if (isForbiddenCodePoint(cp)) {
            if (isReplacedBySpace(cp)) out += " "
        } else {
            out += ch
        }
    }
    return out
}

/** True if the string contains no forbidden code point and no lone surrogate. */
export function isCleanText(s: string): boolean {
    for (const ch of s) {
        const cp = ch.codePointAt(0) ?? 0
        if (isForbiddenCodePoint(cp) || (cp >= 0xd800 && cp <= 0xdfff)) return false
    }
    return true
}

/** "N 文字" of SPEC §3.1 — number of Unicode scalar values. */
export function scalarLength(s: string): number {
    let n = 0
    for (const _ of s) n += 1
    return n
}

/** First `max` scalar values of `s`. */
export function truncateScalars(s: string, max: number): string {
    if (max <= 0) return ""
    let n = 0
    let out = ""
    for (const ch of s) {
        if (n === max) break
        out += ch
        n += 1
    }
    return out
}

/** Whitespace of the quality check (SPEC §9.1): U+0009–000D, U+0020, U+3000. */
export function isQualityWhitespace(cp: number): boolean {
    return (cp >= 0x09 && cp <= 0x0d) || cp === 0x20 || cp === 0x3000
}

/** `U+XXXX` (at least four upper-case hex digits). */
export function codePointLabel(cp: number): string {
    return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`
}

/** Lower-case hex of bytes. */
export function toHex(bytes: Uint8Array): string {
    let s = ""
    for (let i = 0; i < bytes.length; i += 1) s += (bytes[i] as number).toString(16).padStart(2, "0")
    return s
}
