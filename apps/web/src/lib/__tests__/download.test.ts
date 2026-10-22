import { describe, expect, it } from "vitest"

import { canUseClipboard, contractFileName, copyText, downloadBytes, safeFileStem } from "../download.js"

describe("file names", () => {
    it("keeps Unicode letters and strips unsafe characters", () => {
        expect(safeFileStem("業務委託契約書")).toBe("業務委託契約書")
        expect(safeFileStem('a/b\\c:d*e?f"g<h>i|j')).toBe("a b c d e f g h i j")
        expect(safeFileStem("  ..hidden. ")).toBe("hidden")
        expect(safeFileStem("")).toBe("printhash")
        expect(safeFileStem("///", "x")).toBe("x")
    })

    it("removes control and bidi override characters", () => {
        const rlo = String.fromCodePoint(0x202e)
        const lsep = String.fromCodePoint(0x2028)
        const isolate = String.fromCodePoint(0x2066)
        expect(safeFileStem(`evil${rlo}fdp.exe`)).toBe("evil fdp.exe")
        expect(safeFileStem(`a${lsep}b${isolate}c\u0007d`)).toBe("a b c d")
    })

    it("limits the stem to 80 scalar values", () => {
        expect(Array.from(safeFileStem("あ".repeat(200))).length).toBe(80)
        expect(Array.from(safeFileStem("😀".repeat(100))).length).toBe(80)
    })

    it("builds printhash-<title>-<txid8>.<ext>", () => {
        const txid = "ab".repeat(32)
        expect(contractFileName("NDA v2", txid, "pdf")).toBe("printhash-NDA v2-abababab.pdf")
        expect(contractFileName("", null, "bsc")).toBe("printhash-contract.bsc")
        expect(contractFileName("x", "not-a-txid", "pdf")).toBe("printhash-x.pdf")
    })
})

describe("outside the browser", () => {
    it("reports failure instead of throwing", async () => {
        expect(canUseClipboard()).toBe(false)
        expect(await copyText("x")).toBe(false)
        expect(await downloadBytes(new Uint8Array([1]), "a.bin", "application/octet-stream")).toBe("failed")
    })
})
