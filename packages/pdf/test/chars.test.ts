import { describe, expect, it } from "vitest"

import {
    codePointLabel,
    isCleanText,
    isForbiddenCodePoint,
    isQualityWhitespace,
    sanitizeText,
    scalarLength,
    toHex,
    truncateScalars,
} from "../src/chars"

describe("SPEC §3.1 forbidden characters", () => {
    it("classifies every forbidden range and its neighbours", () => {
        const forbidden = [0x00, 0x09, 0x0a, 0x1f, 0x7f, 0x85, 0x9f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069]
        const allowed = [0x20, 0x7e, 0xa0, 0x2027, 0x202f, 0x2065, 0x206a, 0x3000, 0x3042, 0x1f600]
        for (const cp of forbidden) expect(isForbiddenCodePoint(cp), codePointLabel(cp)).toBe(true)
        for (const cp of allowed) expect(isForbiddenCodePoint(cp), codePointLabel(cp)).toBe(false)
    })

    it("replaces \\t, U+0085, U+2028, U+2029 by a space and deletes the others", () => {
        expect(sanitizeText("a\tb\u0085c d e")).toBe("a b c d e")
        expect(sanitizeText("x\u0000y\u0007z\u001f\u007f\u009f‪‮⁦⁩!")).toBe("xyz!")
        expect(sanitizeText("改\n行\r")).toBe("改行")
        expect(sanitizeText("契約書 第1条")).toBe("契約書 第1条")
    })

    it("turns lone surrogates into U+FFFD (the UTF-8 encoder result)", () => {
        expect(sanitizeText("a\ud800b")).toBe("a�b")
        expect(sanitizeText("😀")).toBe("😀")
        expect(isCleanText("a\ud800")).toBe(false)
        expect(isCleanText("ok 😀")).toBe(true)
        expect(isCleanText("tab\t")).toBe(false)
    })
})

describe("character helpers", () => {
    it("counts Unicode scalar values", () => {
        expect(scalarLength("😀あa")).toBe(3)
        expect(truncateScalars("😀あいう", 2)).toBe("😀あ")
        expect(truncateScalars("abc", 0)).toBe("")
        expect(truncateScalars("ab", 5)).toBe("ab")
    })

    it("formats code points and hex", () => {
        expect(codePointLabel(0x41)).toBe("U+0041")
        expect(codePointLabel(0x1f600)).toBe("U+1F600")
        expect(toHex(Uint8Array.from([0, 15, 255]))).toBe("000fff")
    })

    it("knows the quality-check whitespace set", () => {
        for (const cp of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x3000]) expect(isQualityWhitespace(cp)).toBe(true)
        for (const cp of [0x08, 0x0e, 0xa0, 0x41, 0x3042]) expect(isQualityWhitespace(cp)).toBe(false)
    })
})
