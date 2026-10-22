import { describe, expect, it } from "vitest"
import {
    charCount,
    checkStr,
    decodeSv,
    decodeUv,
    encodeSv,
    encodeUv,
    findForbiddenChar,
    isForbiddenCodePoint,
    SV_MAX,
    SV_MIN,
    sanitizeText,
    toHex,
    UV_MAX,
    utf8Decode,
    uvLength,
} from "../src/index"
import { hexToBytes } from "./helpers"

describe("uv (SPEC §3.1)", () => {
    const cases: Array<[number, string]> = [
        [0, "00"],
        [1, "01"],
        [127, "7f"],
        [128, "8001"],
        [300, "ac02"],
        [16383, "ff7f"],
        [16384, "808001"],
        [2 ** 32 - 1, "ffffffff0f"],
        [2 ** 49 - 1, "ffffffffffff7f"],
        [2 ** 49, "8080808080808001"],
        [UV_MAX, "ffffffffffffff0f"],
    ]
    it.each(cases)("encodes %d as %s and decodes back", (n, hex) => {
        expect(toHex(encodeUv(n))).toBe(hex)
        expect(uvLength(n)).toBe(hex.length / 2)
        const d = decodeUv(hexToBytes(hex))
        expect(d).toEqual({ ok: true, value: { value: n, length: hex.length / 2 } })
    })

    it("rejects values above 2^53-1 when encoding", () => {
        expect(() => encodeUv(2 ** 53)).toThrow(RangeError)
        expect(() => encodeUv(-1)).toThrow(RangeError)
        expect(() => encodeUv(1.5)).toThrow(RangeError)
    })

    it("rejects 2^53 (8 bytes, value overflow)", () => {
        const r = decodeUv(hexToBytes("8080808080808010"))
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.rule).toBe("RANGE")
    })

    it("rejects continuation into a 9th byte", () => {
        const r = decodeUv(hexToBytes("808080808080808001"))
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.rule).toBe("FRAME")
    })

    it("rejects non-minimal encodings", () => {
        for (const hex of ["8000", "808000", "ff00", "81808000"]) {
            const r = decodeUv(hexToBytes(hex))
            expect(r.ok, hex).toBe(false)
            if (!r.ok) expect(r.error.message).toMatch(/non-minimal/)
        }
    })

    it("rejects truncated input", () => {
        for (const hex of ["", "80", "ffff"]) {
            expect(decodeUv(hexToBytes(hex)).ok, hex).toBe(false)
        }
    })
})

describe("uv 8-byte upper range", () => {
    it("accepts exactly 2^53-1 and rejects 2^53..2^56-1", () => {
        expect(decodeUv(hexToBytes("ffffffffffffff0f"))).toEqual({
            ok: true,
            value: { value: UV_MAX, length: 8 },
        })
        for (const hex of ["ffffffffffffff10", "ffffffffffffff7f", "8080808080808040"]) {
            const r = decodeUv(hexToBytes(hex))
            expect(r.ok, hex).toBe(false)
        }
    })
})

describe("sv (SPEC §3.1)", () => {
    const cases: Array<[number, string]> = [
        [0, "00"],
        [-1, "01"],
        [1, "02"],
        [-64, "7f"],
        [64, "8001"],
        [SV_MAX, "feffffff0f"],
        [SV_MIN, "ffffffff0f"],
    ]
    it.each(cases)("encodes %d as %s and decodes back", (n, hex) => {
        expect(toHex(encodeSv(n))).toBe(hex)
        expect(decodeSv(hexToBytes(hex))).toEqual({
            ok: true,
            value: { value: n, length: hex.length / 2 },
        })
    })

    it("rejects zigzag values ≥ 2^32 (outside [-2^31, 2^31-1])", () => {
        const r = decodeSv(hexToBytes("8080808010")) // z = 2^32
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.rule).toBe("RANGE")
    })

    it("refuses to encode out-of-range values", () => {
        expect(() => encodeSv(SV_MAX + 1)).toThrow(RangeError)
        expect(() => encodeSv(SV_MIN - 1)).toThrow(RangeError)
    })
})

describe("str rules (SPEC §3.1)", () => {
    it("decodes UTF-8 fatally and keeps a leading BOM", () => {
        expect(utf8Decode(hexToBytes("efbbbf41"))).toBe("﻿A")
        expect(utf8Decode(hexToBytes("c080"))).toBeNull() // overlong
        expect(utf8Decode(hexToBytes("eda080"))).toBeNull() // surrogate
        expect(utf8Decode(hexToBytes("e3"))).toBeNull() // truncated
        expect(utf8Decode(hexToBytes("f4908080"))).toBeNull() // > U+10FFFF
        expect(utf8Decode(hexToBytes("ff"))).toBeNull()
    })

    it("counts Unicode scalar values", () => {
        expect(charCount("")).toBe(0)
        expect(charCount("abc")).toBe(3)
        expect(charCount("日本語")).toBe(3)
        expect(charCount("😀😀")).toBe(2)
        expect(charCount("é")).toBe(2) // no normalisation
    })

    it("identifies every forbidden range", () => {
        const forbidden = [0x00, 0x09, 0x0a, 0x1f, 0x7f, 0x85, 0x9f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069]
        const allowed = [0x20, 0x7e, 0xa0, 0x2027, 0x202f, 0x2065, 0x206a, 0xfeff, 0x3000, 0x1f600]
        for (const cp of forbidden) expect(isForbiddenCodePoint(cp), cp.toString(16)).toBe(true)
        for (const cp of allowed) expect(isForbiddenCodePoint(cp), cp.toString(16)).toBe(false)
        expect(findForbiddenChar("ok‮evil")).toBe(0x202e)
        expect(findForbiddenChar("fine")).toBe(-1)
    })

    it("checkStr enforces length in characters, forbidden chars and well-formedness", () => {
        expect(checkStr("a".repeat(200), 1, 200)).toBeNull()
        expect(checkStr("a".repeat(201), 1, 200)).toMatch(/length 201/)
        expect(checkStr("😀".repeat(200), 1, 200)).toBeNull() // 400 UTF-16 units, 200 characters
        expect(checkStr("", 1, 200)).toMatch(/length 0/)
        expect(checkStr("a\tb", 0, 10)).toMatch(/U\+0009/)
        expect(checkStr("\uD800", 0, 10)).toMatch(/surrogate/)
    })

    it("sanitizer replaces TAB/U+0085/U+2028/U+2029 with spaces and strips the rest", () => {
        expect(sanitizeText("a\tb\u0085c d e")).toBe("a b c d e")
        expect(sanitizeText("x\u0000y\u001Fz\u007F\u009F‪‮⁦⁩!")).toBe("xyz!")
        expect(sanitizeText("line1\r\nline2")).toBe("line1line2")
        expect(sanitizeText("ok 😀 　")).toBe("ok 😀 　")
        expect(sanitizeText("bad\uD800x\uDC00")).toBe("bad�x�")
        expect(findForbiddenChar(sanitizeText("\u0001\t "))).toBe(-1)
    })
})

describe("geometry / identifier helpers", () => {
    it("converts UI percentages to q rectangles per §3.8 and back", async () => {
        const { fieldRectFromPercent, fieldRectToPercent } = await import("../src/index")
        const page = { w_q: 5953, h_q: 8419 }
        const r = fieldRectFromPercent(page, { xPct: 10, yPct: 20, widthPct: 30, heightPct: 5 })
        // x = round(595.3) = 595, r = round(2381.2) = 2381, t = round(1683.8) = 1684, b = round(2104.75) = 2105
        expect(r).toEqual({ x_q: 595, y_q: 8419 - 2105, w_q: 2381 - 595, h_q: 2105 - 1684 })
        const back = fieldRectToPercent(page, r)
        expect(back.xPct).toBeCloseTo(10, 1)
        expect(back.yPct).toBeCloseTo(20, 1)
        expect(back.widthPct).toBeCloseTo(30, 1)
        expect(back.heightPct).toBeCloseTo(5, 1)
    })

    it("normalises contract ids and outpoints", async () => {
        const {
            normalizeContractId,
            outpointFromTxidHex,
            encodeOutpoint,
            outpointTxidHex,
            txidHexToInternal,
            txidInternalToHex,
        } = await import("../src/index")
        const id = "AB".repeat(32)
        expect(normalizeContractId(`  ${id}\n`)).toBe("ab".repeat(32))
        expect(normalizeContractId("ab".repeat(31))).toBeNull()
        expect(normalizeContractId("zz".repeat(32))).toBeNull()
        const disp = "00".repeat(31) + "01"
        const o = outpointFromTxidHex(disp, 0x0a0b0c0d)!
        expect(o.txid[0]).toBe(1)
        expect(toHex(encodeOutpoint(o))).toBe("01" + "00".repeat(31) + "0d0c0b0a")
        expect(outpointTxidHex(o)).toBe(disp)
        expect(outpointFromTxidHex(disp, -1)).toBeNull()
        expect(outpointFromTxidHex("xyz", 0)).toBeNull()
        expect(txidInternalToHex(txidHexToInternal(disp)!)).toBe(disp)
    })
})
