import { createHash } from "node:crypto"

import { PDFDocument } from "@cantoo/pdf-lib"
import { type Doc, decodeDoc, encodeDoc, GraphicKind, Locale, type Page, type TextRun } from "@printhash/bsc"
import { beforeAll, describe, expect, it } from "vitest"
import { CHECK_MARK } from "../src/annotations"
import { isCleanText } from "../src/chars"
import { LIMITS } from "../src/constants"
import {
    DEFAULT_EXTRACT_BUDGET,
    type ExtractResult,
    extractPdf,
    isBoldFontName,
    limitSizes,
    PdfExtractAbortedError,
    PdfExtractError,
    PdfTooComplexError,
} from "../src/extract"
import { FontIntegrityError } from "../src/font"
import { graphicIsValid, runFitsPage } from "../src/geometry"
import { buildImageOnlyPdf, buildMainPdf, buildRawPdf, MAIN, type MainFixture, nestedLineForms } from "./fixtures"
import { bundledFontBytes, nodePdfjsAssets } from "./helpers"
import { COUNTERPARTY_PUB, ISSUER_PUB } from "./sample-input"

const q = (pt: number) => Math.round(pt * 10)

let fx: MainFixture
let r: ExtractResult

beforeAll(async () => {
    fx = await buildMainPdf()
    r = await extractPdf(fx.bytes, {
        font: bundledFontBytes(),
        assets: nodePdfjsAssets(),
        fileName: "業務\u0007委託\t契約.pdf",
    })
})

const runsOn = (page: number): TextRun[] => r.text.filter((t) => t.page === page)
const find = (text: string): TextRun => {
    const t = r.text.find((x) => x.text === text)
    if (!t) throw new Error(`run not found: ${text} in ${JSON.stringify(r.text.map((x) => x.text))}`)
    return t
}
const width = (text: string, size: number) => fx.widths[`${text}@${size}`] as number

describe("extractPdf — document level", () => {
    it("declares SOURCE (sha256, size, sanitised file name)", () => {
        expect(Buffer.from(r.source.pdfSha256).toString("hex")).toBe(
            createHash("sha256").update(fx.bytes).digest("hex"),
        )
        expect(r.source.pdfSize).toBe(fx.bytes.length)
        expect(r.source.fileName).toBe("業務委託 契約.pdf")
    })

    it("reports page sizes in the display frame (/Rotate and CropBox applied)", () => {
        expect(r.pages).toEqual<Page[]>([
            { w_q: 6000, h_q: 8000 },
            { w_q: 4000, h_q: 6000 }, // 600×400 rotated by 90°
            { w_q: 4000, h_q: 5000 }, // CropBox 400×500
            { w_q: 5000, h_q: 5000 },
            { w_q: 5000, h_q: 7000 },
            { w_q: 3000, h_q: 3000 },
        ])
    })

    it("emits only runs and graphics that satisfy the BSC1 constraints", () => {
        for (const t of r.text) {
            const page = r.pages[t.page - 1] as Page
            expect(runFitsPage(t, page, 0), t.text).toBe(true)
            expect(t.size_qq).toBeGreaterThanOrEqual(LIMITS.minSizeQq)
            expect(t.size_qq).toBeLessThanOrEqual(LIMITS.maxSizeQq)
            expect(t.text.length).toBeGreaterThan(0)
            expect(isCleanText(t.text)).toBe(true)
            expect(Number.isInteger(t.x_q) && Number.isInteger(t.y_q) && Number.isInteger(t.width_q)).toBe(true)
        }
        for (const g of r.graphics) expect(graphicIsValid(g, r.pages[g.page - 1] as Page)).toBe(true)
        // Pages are non-decreasing (the codec encodes page deltas).
        const pages = r.text.map((t) => t.page)
        expect([...pages].sort((a, b) => a - b)).toEqual(pages)
    })
})

describe("extractPdf — text", () => {
    it("extracts horizontal text in several sizes with exact coordinates and widths", () => {
        expect(find(MAIN.title.text)).toEqual({
            page: 1,
            x_q: q(MAIN.title.x),
            y_q: q(MAIN.title.y),
            size_qq: 96,
            width_q: q(width(MAIN.title.text, 24)),
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: "契約書",
        })
        expect(find(MAIN.article.text)).toMatchObject({
            x_q: 720,
            y_q: 6500,
            size_qq: 48,
            width_q: q(width(MAIN.article.text, 12)),
        })
    })

    it("merges adjacent items and keeps distant ones apart", () => {
        const merged = find(MAIN.partA.text + MAIN.partB.text)
        expect(merged).toMatchObject({
            x_q: 720,
            y_q: 6200,
            size_qq: 42,
            width_q: q(width(MAIN.partA.text, 10.5) + width(MAIN.partB.text, 10.5)),
        })
        expect(find(MAIN.farWord.text)).toMatchObject({ x_q: 4000, y_q: 6200, size_qq: 42 })
        // Body order on page 1 follows the content stream.
        expect(runsOn(1).map((t) => t.text)).toEqual([
            MAIN.title.text,
            MAIN.article.text,
            MAIN.partA.text + MAIN.partB.text,
            MAIN.farWord.text,
            MAIN.bold.text,
            MAIN.plain.text,
        ])
    })

    it("estimates bold from the font", () => {
        expect(find(MAIN.bold.text).boldGuess).toBe(true)
        expect(find(MAIN.plain.text).boldGuess).toBe(false)
        expect(isBoldFontName("ABCDEF+HiraKakuPro-W6")).toBe(true)
        expect(isBoldFontName("NotoSansJP-Regular")).toBe(false)
        expect(isBoldFontName("Foo-W3")).toBe(false)
    })

    it("maps a /Rotate 90 page into the display frame (k = 3)", () => {
        // display = (uy, w − ux) on a 600-wide MediaBox
        expect(find(MAIN.page2.text)).toMatchObject({
            page: 2,
            x_q: q(MAIN.page2.y),
            y_q: q(MAIN.page2.w - MAIN.page2.x),
            size_qq: 56,
            width_q: q(width(MAIN.page2.text, 14)),
            orientation: { kind: "quarter", k: 3 },
        })
    })

    it("subtracts the CropBox offset", () => {
        expect(find(MAIN.page3.text)).toMatchObject({
            page: 3,
            x_q: q(MAIN.page3.x - MAIN.page3.crop.x),
            y_q: q(MAIN.page3.y - MAIN.page3.crop.y),
            size_qq: 48,
        })
    })

    it("keeps 45° text as an arbitrary angle and Identity-V text as vertical", () => {
        const a = MAIN.page4.angled
        expect(find(a.text)).toMatchObject({
            page: 4,
            x_q: q(a.x),
            y_q: q(a.y),
            size_qq: 48,
            orientation: { kind: "angle", angle_dd: 450 },
            width_q: q(width(a.text, 12)),
        })
        const v = MAIN.page4.vertical
        expect(find(v.text)).toMatchObject({
            page: 4,
            x_q: q(v.x),
            y_q: q(v.y),
            size_qq: 48,
            orientation: { kind: "vertical" },
            width_q: q(3 * v.size),
        })
    })

    it("adds AcroForm values after the body runs of their page", () => {
        const tf = MAIN.page5.textField
        expect(find(tf.value)).toMatchObject({
            page: 5,
            x_q: q(tf.x + 2),
            y_q: q(tf.y + (tf.h - tf.fontSize) / 2 + 0.2 * tf.fontSize),
            size_qq: tf.fontSize * 4,
            width_q: q(width(tf.value, tf.fontSize)),
            orientation: { kind: "quarter", k: 0 },
        })
        const checks = runsOn(5).filter((t) => t.text === CHECK_MARK)
        expect(checks).toHaveLength(1)
        const c = MAIN.page5.checked
        const check = checks[0] as TextRun
        expect(check.size_qq).toBe(48) // clamp(20 × 0.6, 6, 12)
        expect(check.x_q + check.width_q / 2).toBeCloseTo(q(c.x + c.w / 2), -1)
        expect(check.x_q).toBeLessThan(q(c.x + c.w / 2))
    })

    it("drops runs outside the page or outside 4..400pt and lists them", () => {
        expect(r.text.some((t) => t.text.includes("はみ"))).toBe(false)
        expect(r.text.some((t) => t.text === MAIN.tiny.text)).toBe(false)
        expect(r.dropped).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ kind: "text", page: 1, reason: "outOfPage" }),
                { kind: "text", page: 1, reason: "size", text: MAIN.tiny.text },
            ]),
        )
    })
})

describe("extractPdf — graphics", () => {
    it("extracts lines and axis-aligned rectangles in drawing order", () => {
        const p1 = r.graphics.filter((g) => g.page === 1)
        const sr = MAIN.strokedRect
        const fr = MAIN.filledRect
        expect(p1).toEqual([
            { page: 1, kind: GraphicKind.Line, x1_q: 720, y1_q: 5800, x2_q: 5280, y2_q: 5800, strokeW_q: 10 },
            {
                page: 1,
                kind: GraphicKind.StrokedRect,
                x1_q: q(sr.x),
                y1_q: q(sr.y),
                x2_q: q(sr.x + sr.w),
                y2_q: q(sr.y + sr.h),
                strokeW_q: q(sr.border),
            },
            {
                page: 1,
                kind: GraphicKind.FilledRect,
                x1_q: q(fr.x),
                y1_q: q(fr.y),
                x2_q: q(fr.x + fr.w),
                y2_q: q(fr.y + fr.h),
                gray: 128,
            },
        ]) // the white rectangle and the circle are dropped
    })

    it("maps graphics on a rotated page", () => {
        expect(r.graphics.filter((g) => g.page === 2)).toEqual([
            { page: 2, kind: GraphicKind.Line, x1_q: 500, y1_q: 5500, x2_q: 500, y2_q: 4500, strokeW_q: 10 },
        ])
    })
})

describe("extractPdf — quality report", () => {
    it("passes with W1 (empty page), W2 (image page), W4 (unchecked box) and DROPPED", () => {
        expect(r.quality.ok).toBe(true)
        expect(r.quality.errors).toEqual([])
        expect(r.quality.undrawableCount).toBe(0)
        const codes = r.quality.warnings.map((w) => w.code)
        expect(codes).toEqual(["W1", "W2", "W4", "DROPPED"])
        expect(r.quality.warnings[0]).toEqual({ code: "W1", pages: [6] })
        expect(r.quality.warnings[1]).toEqual({ code: "W2", pages: [1] })
        expect(r.quality.warnings[2]).toEqual({ code: "W4", pages: [5], annotations: [{ page: 5, subtype: "Widget" }] })
        const chars = r.text.reduce((n, t) => n + [...t.text].filter((c) => c !== " ").length, 0)
        expect(r.quality.charCount).toBe(chars)
    })

    it("E1 for a PDF without text (image only)", async () => {
        const res = await extractPdf(await buildImageOnlyPdf(), { font: bundledFontBytes(), assets: nodePdfjsAssets() })
        expect(res.quality.ok).toBe(false)
        expect(res.quality.errors).toEqual([{ code: "E1" }])
        expect(res.quality.warnings).toEqual([
            { code: "W1", pages: [1] },
            { code: "W2", pages: [1] },
        ])
        expect(res.text).toEqual([])
    })
})

describe("extractPdf — failures", () => {
    it("refuses to run with a font that does not match the pinned hash", async () => {
        const bad = bundledFontBytes().slice()
        bad[100] = (bad[100] as number) ^ 0xff
        await expect(extractPdf(fx.bytes, { font: bad, assets: nodePdfjsAssets() })).rejects.toBeInstanceOf(
            FontIntegrityError,
        )
    })

    it("throws INVALID_PDF for non-PDF bytes", async () => {
        const err = await extractPdf(new TextEncoder().encode("not a pdf at all"), {
            font: bundledFontBytes(),
            assets: nodePdfjsAssets(),
        }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(PdfExtractError)
        expect((err as PdfExtractError).code).toBe("INVALID_PDF")
    })

    it("throws TOO_MANY_PAGES above 500 pages", async () => {
        const pdf = await PDFDocument.create()
        for (let i = 0; i < LIMITS.maxPages + 1; i += 1) pdf.addPage([100, 100])
        const err = await extractPdf(await pdf.save(), { font: bundledFontBytes(), assets: nodePdfjsAssets() }).catch(
            (e: unknown) => e,
        )
        expect((err as PdfExtractError).code).toBe("TOO_MANY_PAGES")
    })

    it("does not detach or modify the caller buffer", async () => {
        const copy = fx.bytes.slice()
        await extractPdf(copy, { font: bundledFontBytes(), assets: nodePdfjsAssets() })
        expect(copy.byteLength).toBe(fx.bytes.byteLength)
        expect(Buffer.compare(Buffer.from(copy), Buffer.from(fx.bytes))).toBe(0)
    })
})

describe("extractPdf — BSC1 compatibility", () => {
    it("yields PAGES / TEXT / GRAPHICS / SOURCE that the @printhash/bsc codec encodes and strictly decodes", () => {
        const doc: Doc = {
            version: 1,
            meta: {
                title: "抽出テスト",
                createdAt: 1_760_000_000,
                issuerPub: ISSUER_PUB,
                counterpartyPub: COUNTERPARTY_PUB,
                issuerName: "",
                counterpartyName: "",
                expiresAt: 0,
                locale: Locale.Ja,
                renderProfile: 1,
                anchor: { txid: new Uint8Array(32).fill(7), vout: 0 },
            },
            source: r.source,
            pages: r.pages,
            text: r.text,
            graphics: r.graphics,
            fields: [],
            fills: [],
        }
        const enc = encodeDoc(doc)
        expect(enc.ok, enc.ok ? "" : JSON.stringify(enc.error)).toBe(true)
        if (!enc.ok) return
        const dec = decodeDoc(enc.value)
        expect(dec.ok, dec.ok ? "" : JSON.stringify(dec.error)).toBe(true)
        if (!dec.ok) return
        expect(dec.value.pages).toEqual(r.pages)
        expect(dec.value.text).toEqual(r.text)
        expect(dec.value.graphics).toEqual(r.graphics)
        expect(dec.value.source).toEqual(r.source)
    })
})

describe("limitSizes", () => {
    it("keeps the most frequent sizes and maps the others to the nearest kept size", () => {
        const mk = (size_qq: number): TextRun => ({
            page: 1,
            x_q: 0,
            y_q: 0,
            size_qq,
            width_q: 0,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: "x",
        })
        const runs = [mk(40), mk(40), mk(48), mk(48), mk(44), mk(60)]
        const out = limitSizes(runs, 2)
        expect(out.snapped).toBe(2)
        expect(out.runs.map((x) => x.size_qq)).toEqual([40, 40, 48, 48, 40, 48])
        expect(limitSizes(runs, 4).snapped).toBe(0)
    })
})

const extractRaw = async (bytes: Uint8Array, extra: Partial<Parameters<typeof extractPdf>[1]> = {}) =>
    extractPdf(bytes, { font: bundledFontBytes(), assets: nodePdfjsAssets(), ...extra })

describe("extractPdf — clipping, form BBox, optional content, dark fills (PDF-3)", () => {
    it("cuts a fill to the active `re W n` clip (no page-wide black background)", async () => {
        const r2 = await extractRaw(
            await buildRawPdf([
                {
                    w: 600,
                    h: 800,
                    content:
                        "q 100 700 200 20 re W n 0 g 0 0 600 800 re f Q\nBT /F1 12 Tf 100 400 Td (Clipped background) Tj ET",
                },
            ]),
        )
        expect(r2.graphics).toEqual([
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 1000, y1_q: 7000, x2_q: 3000, y2_q: 7200, gray: 0 },
        ])
        expect(r2.text.map((t) => t.text)).toEqual(["Clipped background"])
        expect(r2.quality.warnings).toEqual([])
    })

    it("clips form XObject content to the form /BBox", async () => {
        const r2 = await extractRaw(
            await buildRawPdf([
                {
                    w: 600,
                    h: 800,
                    content: "/X Do\nBT /F1 12 Tf 100 400 Td (Form bbox) Tj ET",
                    forms: { X: { content: "0 g 0 0 600 800 re f", bbox: [0, 0, 10, 10] } },
                },
            ]),
        )
        expect(r2.graphics).toEqual([
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 0, y1_q: 0, x2_q: 100, y2_q: 100, gray: 0 },
        ])
    })

    it("skips graphics and text inside optional content that is off", async () => {
        const r2 = await extractRaw(
            await buildRawPdf([
                {
                    w: 600,
                    h: 800,
                    ocgs: { L1: false, L2: true },
                    content: [
                        "/OC /L1 BDC 0 g 0 0 100 100 re f BT /F1 12 Tf 50 300 Td (HiddenLayerText) Tj ET EMC",
                        "/OC /L2 BDC 0.5 g 200 0 100 100 re f BT /F1 12 Tf 50 200 Td (ShownLayerText) Tj ET EMC",
                        "BT /F1 12 Tf 50 500 Td (VisibleText) Tj ET",
                    ].join("\n"),
                },
            ]),
        )
        expect(r2.text.map((t) => t.text)).toEqual(["ShownLayerText", "VisibleText"])
        expect(r2.graphics).toEqual([
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 2000, y1_q: 0, x2_q: 3000, y2_q: 1000, gray: 128 },
        ])
    })

    it("drops a dark fill under text (white-on-black would render black-on-black) and reports it", async () => {
        const r2 = await extractRaw(
            await buildRawPdf([
                {
                    w: 600,
                    h: 800,
                    content: [
                        "0 g 100 600 200 20 re f 1 g BT /F1 12 Tf 110 605 Td (WhiteOnBlack) Tj ET",
                        "0 g 100 500 300 0.5 re f 0 g BT /F1 12 Tf 110 503 Td (Underlined) Tj ET", // thin rule under text: kept
                        "0.8 g 100 300 200 20 re f 0 g BT /F1 12 Tf 110 305 Td (OnLightGray) Tj ET", // light fill: kept
                    ].join("\n"),
                },
            ]),
        )
        expect(r2.text.map((t) => t.text)).toEqual(["WhiteOnBlack", "Underlined", "OnLightGray"])
        expect(r2.graphics).toEqual([
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 1000, y1_q: 5000, x2_q: 4000, y2_q: 5005, gray: 0 },
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 1000, y1_q: 3000, x2_q: 3000, y2_q: 3200, gray: 204 },
        ])
        expect(r2.dropped).toEqual([
            { kind: "graphic", page: 1, reason: "darkUnderText", graphicKind: GraphicKind.FilledRect },
        ])
        expect(r2.quality.warnings).toEqual([{ code: "DROPPED", pages: [1], items: r2.dropped }])
    })
})

describe("extractPdf — rotated vertical text (PDF-4)", () => {
    it("keeps Identity-V text on a /Rotate 90 page along its original column", async () => {
        const r2 = await extractRaw(
            await buildRawPdf([
                {
                    w: 500,
                    h: 500,
                    rotate: 90,
                    vertical: "縦書きの文",
                    content: "BT /FV 12 Tf 1 0 0 1 250 400 Tm <VHEX> Tj ET",
                },
            ]),
        )
        const run = r2.text.find((t) => t.text === "縦書きの文")
        expect(run).toBeDefined()
        // Glyph origins (400,250), (388,250), … flow left (k = 2); baseline 0.38·12 above the column centre.
        expect(run).toMatchObject({ x_q: 4000, orientation: { kind: "quarter", k: 2 }, width_q: 600 })
        expect(Math.abs((run as TextRun).y_q - 2546)).toBeLessThanOrEqual(1)
    })
})

describe("extractPdf — work budget and cancellation (PDF-5)", () => {
    it("stops at the wall-clock limit with PdfTooComplexError", async () => {
        const err = await extractRaw(fx.bytes, { budget: { timeoutMs: 1 } }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(PdfTooComplexError)
        expect((err as PdfTooComplexError).reason).toBe("TIMEOUT")
    })

    it("aborts between pages when the signal fires and reports no further progress", async () => {
        const ctrl = new AbortController()
        const progress: number[] = []
        const err = await extractRaw(fx.bytes, {
            signal: ctrl.signal,
            onProgress: (done) => {
                progress.push(done)
                if (done === 2) ctrl.abort()
            },
        }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(PdfExtractAbortedError)
        expect((err as Error).name).toBe("AbortError")
        expect(progress).toEqual([1, 2])
        const pre = new AbortController()
        pre.abort()
        await expect(extractRaw(fx.bytes, { signal: pre.signal })).rejects.toBeInstanceOf(PdfExtractAbortedError)
    })

    it("refuses a page whose operator list exceeds the operator budget", async () => {
        const bytes = await buildRawPdf([
            { w: 600, h: 800, content: "/X Do", forms: { X: nestedLineForms(2, 10, 50) } },
        ])
        const err = await extractRaw(bytes, { budget: { maxPageOperators: 1000 } }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(PdfTooComplexError)
        expect((err as PdfTooComplexError).reason).toBe("OPERATORS")
    })

    it("counts GRAPHICS beyond the limit without storing them (exact GRAPHICS_LIMIT count)", async () => {
        // 3.5 KB of PDF → 3 levels × 10 calls × 50 lines = 50 000 lines.
        const bytes = await buildRawPdf([
            {
                w: 600,
                h: 800,
                content: "/X Do\nBT /F1 12 Tf 100 700 Td (Many lines) Tj ET",
                forms: { X: nestedLineForms(3, 10, 50) },
            },
        ])
        expect(bytes.length).toBeLessThan(8000)
        const r2 = await extractRaw(bytes)
        expect(r2.graphics).toEqual([])
        expect(r2.quality.warnings).toEqual([{ code: "GRAPHICS_LIMIT", count: 50_000 }])
    })

    it("raises TOO_MANY_RUNS from the raw run count without reading further pages", async () => {
        expect(DEFAULT_EXTRACT_BUDGET.maxRawRuns).toBe(4 * LIMITS.maxRuns)
        const progress: number[] = []
        const err = await extractRaw(fx.bytes, {
            budget: { maxRawRuns: 3 },
            onProgress: (done) => progress.push(done),
        }).catch((e: unknown) => e)
        expect(err).toBeInstanceOf(PdfExtractError)
        expect((err as PdfExtractError).code).toBe("TOO_MANY_RUNS")
        expect(progress).toEqual([1])
    })
})
