import { createHash } from "node:crypto"

import fontkit from "@cantoo/fontkit"
import { PDFDocument } from "@cantoo/pdf-lib"
import { describe, expect, it } from "vitest"

import { BUNDLED_FONT_SHA256, BUNDLED_FONT_URL } from "../src/constants"
import { FontIntegrityError, loadBundledFont, openFontMetrics, verifyFontBytes } from "../src/font"
import { bundledFontBytes } from "./helpers"

describe("bundled font pinning", () => {
    it("accepts the bundled TTF", async () => {
        const bytes = bundledFontBytes()
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(BUNDLED_FONT_SHA256)
        const v = await verifyFontBytes(bytes)
        expect(v.sha256).toBe(BUNDLED_FONT_SHA256)
        expect(v.bytes).toBe(bytes)
        // A VerifiedFont is re-verified, not trusted.
        await expect(verifyFontBytes(v)).resolves.toEqual(v)
    })

    it("rejects any other font bytes", async () => {
        const tampered = bundledFontBytes().slice()
        tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 0x01
        await expect(verifyFontBytes(tampered)).rejects.toBeInstanceOf(FontIntegrityError)
        await expect(verifyFontBytes({ bytes: tampered, sha256: BUNDLED_FONT_SHA256 })).rejects.toThrow(
            /SHA-256 mismatch/,
        )
    })

    it("loads through fetch and verifies", async () => {
        const urls: string[] = []
        const okFetch = (async (url: string) => {
            urls.push(url)
            return new Response(bundledFontBytes() as Uint8Array<ArrayBuffer>)
        }) as unknown as typeof fetch
        const v = await loadBundledFont({ fetchImpl: okFetch })
        expect(v.sha256).toBe(BUNDLED_FONT_SHA256)
        expect(urls).toEqual([BUNDLED_FONT_URL])

        const badFetch = (async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch
        await expect(loadBundledFont({ fetchImpl: badFetch })).rejects.toBeInstanceOf(FontIntegrityError)
        const notFound = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch
        await expect(loadBundledFont({ fetchImpl: notFound })).rejects.toThrow(/HTTP 404/)
    })
})

describe("font metrics", () => {
    it("matches @cantoo/pdf-lib widthOfTextAtSize exactly and reports glyph coverage", async () => {
        const v = await verifyFontBytes(bundledFontBytes())
        const m = openFontMetrics(v)
        const pdf = await PDFDocument.create()
        pdf.registerFontkit(fontkit)
        const font = await pdf.embedFont(v.bytes, { subset: true, customName: "BesignJP" })
        for (const [text, size] of [
            ["契約書", 24],
            ["第1条（目的）", 10.5],
            ["Hello, world", 9],
            ["2026-10-11", 7.25],
            ["✓", 12],
        ] as const) {
            expect(m.widthOfTextAtSize(text, size)).toBe(font.widthOfTextAtSize(text, size))
        }
        expect(m.hasGlyphForCodePoint("あ".codePointAt(0) as number)).toBe(true)
        expect(m.hasGlyphForCodePoint(0x2713)).toBe(true)
        expect(m.hasGlyphForCodePoint(0x0e01)).toBe(false) // Thai
    })
})
