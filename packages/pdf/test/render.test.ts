import { createHash } from "node:crypto"

import fontkit from "@cantoo/fontkit"
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFPage, PDFRawStream, PDFRef } from "@cantoo/pdf-lib"
import {
    type Doc,
    FieldType,
    Locale,
    Party,
    type RenderMode,
    ResponseType,
    type TextRun,
    validateDoc,
} from "@printhash/bsc"
import { unzlibSync } from "fflate"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { RENDER_PRODUCER } from "../src/constants"
import { type ExtractResult, extractPdf } from "../src/extract"
import { FontIntegrityError } from "../src/font"
import { loadPdfjs } from "../src/pdfjs"
import { fitRunSpacing, layoutTextFill, RenderInputError, renderContractPdf, renderModeForStatus } from "../src/render"
import { bundledFontBytes, nodePdfjsAssets } from "./helpers"
import { maxRunsText, PAGE, sampleContract, sampleDoc, sampleInput, sampleResponse, TXID1, TXID2 } from "./sample-input"

const font = () => bundledFontBytes()
const render = (mode: RenderMode, opts?: Parameters<typeof sampleInput>[1]) =>
    renderContractPdf(sampleInput(mode, opts), { font: font() })

/** Decoded content stream(s) of a page. */
function pageContent(page: PDFPage): string {
    const contents = page.node.Contents()
    const streams: PDFRawStream[] = []
    const collect = (obj: unknown) => {
        const v = obj instanceof PDFRef ? page.doc.context.lookup(obj) : obj
        if (v instanceof PDFRawStream) streams.push(v)
        else if (v instanceof PDFArray) for (let i = 0; i < v.size(); i += 1) collect(v.get(i))
    }
    collect(contents)
    return streams
        .map((s) => {
            const raw = s.getContents()
            const filter = s.dict.get(PDFName.of("Filter"))
            return new TextDecoder("latin1").decode(filter ? unzlibSync(raw) : raw)
        })
        .join("\n")
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
    const lib = await loadPdfjs()
    const a = nodePdfjsAssets()
    const task = lib.getDocument({
        data: bytes.slice(),
        cMapUrl: a.cMapUrl,
        cMapPacked: true,
        standardFontDataUrl: a.standardFontDataUrl,
        wasmUrl: a.wasmUrl,
        verbosity: 0,
    })
    try {
        const doc = await task.promise
        const out: string[] = []
        for (let i = 1; i <= doc.numPages; i += 1) {
            const tc = await (await doc.getPage(i)).getTextContent()
            out.push(tc.items.map((it) => ("str" in it ? it.str : "")).join(""))
        }
        return out
    } finally {
        await task.destroy()
    }
}

let executed: Uint8Array
let pending: Uint8Array

beforeAll(async () => {
    executed = await render("EXECUTED")
    pending = await render("PENDING")
})

describe("sample input", () => {
    it("is a valid Doc for the @printhash/bsc validator", () => {
        const v = validateDoc(sampleDoc())
        expect(v.ok, v.ok ? "" : JSON.stringify(v.error)).toBe(true)
    })
})

describe("determinism and integrity", () => {
    it("produces identical bytes for identical input", async () => {
        const again = await render("EXECUTED")
        expect(Buffer.compare(Buffer.from(again), Buffer.from(executed))).toBe(0)
        const pendingAgain = await render("PENDING")
        expect(createHash("sha256").update(pendingAgain).digest("hex")).toBe(
            createHash("sha256").update(pending).digest("hex"),
        )
        expect(Buffer.compare(Buffer.from(executed), Buffer.from(pending))).not.toBe(0)
    })

    it("writes no /ID and starts with a PDF header", () => {
        const s = Buffer.from(executed).toString("latin1")
        expect(s.startsWith("%PDF-")).toBe(true)
        expect(s).not.toMatch(/\/ID\s*\[/)
    })

    it("rejects a font with a different SHA-256", async () => {
        const wrong = font().slice()
        wrong[wrong.length - 10] = (wrong[wrong.length - 10] as number) ^ 0x55
        await expect(renderContractPdf(sampleInput("EXECUTED"), { font: wrong })).rejects.toBeInstanceOf(
            FontIntegrityError,
        )
    })
})

/** 3 000 runs on one page: a third ASCII, the rest short CJK strings (97 distinct). */
function manyRuns(n: number): TextRun[] {
    const out: TextRun[] = []
    for (let i = 0; i < n; i += 1) {
        out.push({
            page: 1,
            x_q: 100 + (i % 50) * 10,
            y_q: 100 + (i % 700) * 10,
            size_qq: 16,
            width_q: 300,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: i % 3 === 0 ? "abcdefghijklmnopqrstuvwxyz0123" : `契約${i % 97}条`,
        })
    }
    return out
}

describe("profile v1 output bytes are pinned", () => {
    // SHA-256 of the outputs as produced by the original v1 renderer (before the
    // PDF-1 speed-ups). Any change here means the bytes changed: that needs a new
    // renderProfile (SPEC §9.2), not a new hash. (Re-pinned once before public
    // release for the besign → PrintHash rebrand of the certificate heading and
    // Producer/Creator strings; only throwaway testnet contracts existed.)
    it("matches the recorded hashes", async () => {
        const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")
        expect(sha(executed)).toBe("960c148468b23371a2d0b2b3d3c89a2b74da8370c92829e5481b0d40b842b3c8")
        expect(sha(pending)).toBe("4d1f44b0d8f051ccb01e730586c585629ecce24014ac7ba9e6e7f3be4fd50c1f")
        expect(sha(await render("PREVIEW", { response: null }))).toBe(
            "0cde43fa9c3493f7883773d2b7030c553b440b8962dfd7f215556a80b0af24cb",
        )
        expect(sha(await render("PENDING", { doc: sampleDoc({ text: manyRuns(3000) }) }))).toBe(
            "0e32d11f3ffcb237ed82237af8b46287e517c5f5a64376c612cb1c4593cb5180",
        )
    })
})

describe("render work grows linearly with the run count (PDF-1)", () => {
    afterEach(() => {
        vi.restoreAllMocks()
    })

    it("does not rescan the /Font dictionary for every run (pdf-lib uniqueKey is O(n) per call)", async () => {
        const uniqueKey = vi.spyOn(PDFDict.prototype, "uniqueKey")
        await render("EXECUTED", { doc: sampleDoc({ text: maxRunsText(undefined, 2000) }) })
        // Only non-font resources (none in EXECUTED: no watermark opacity) may still use it.
        expect(uniqueKey.mock.calls.length).toBeLessThan(10)
    })

    it("lays each horizontal run out once (measure + draw share one fontkit layout)", async () => {
        const proto = Object.getPrototypeOf(fontkit.create(bundledFontBytes())) as {
            layout: (...a: unknown[]) => unknown
        }
        const layout = vi.spyOn(proto, "layout")
        const k = 500
        const runs = Array.from(
            { length: k },
            (_, i): TextRun => ({
                page: 1,
                x_q: 720,
                y_q: 1000 + i * 10,
                size_qq: 40,
                width_q: 400,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: `第${i}条`,
            }),
        )
        await render("EXECUTED", { doc: sampleDoc({ text: [] }) })
        const base = layout.mock.calls.length
        layout.mockClear()
        await render("EXECUTED", { doc: sampleDoc({ text: runs }) })
        expect(layout.mock.calls.length - base).toBe(k)
    })
})

describe("page geometry and metadata", () => {
    it("uses MediaBox = [0 0 w_q/10 h_q/10] without /Rotate or CropBox, plus an A4 certificate", async () => {
        const doc = await PDFDocument.load(executed, { updateMetadata: false })
        const pages = doc.getPages()
        expect(pages.length).toBeGreaterThanOrEqual(3)
        const mb = pages[0]?.getMediaBox()
        expect(mb).toEqual({ x: 0, y: 0, width: PAGE.w_q / 10, height: PAGE.h_q / 10 })
        expect(pages[1]?.getMediaBox()).toEqual({ x: 0, y: 0, width: 400, height: 300 })
        for (const p of pages) {
            expect(p.node.get(PDFName.of("Rotate"))).toBeUndefined()
            expect(p.node.get(PDFName.of("CropBox"))).toBeUndefined()
        }
        for (const p of pages.slice(2)) expect(p.getMediaBox()).toEqual({ x: 0, y: 0, width: 595.28, height: 841.89 })
    })

    it("writes Title, Keywords, Producer/Creator and the declared dates", async () => {
        const doc = await PDFDocument.load(executed, { updateMetadata: false })
        const d = createHash("sha256").update(sampleContract().docBytes).digest("hex")
        expect(doc.getTitle()).toBe("業務委託契約書")
        expect(doc.getKeywords()).toBe(`${TXID1} ${TXID2} ${d}`)
        expect(doc.getProducer()).toBe(RENDER_PRODUCER)
        expect(doc.getCreator()).toBe(RENDER_PRODUCER)
        expect(doc.getCreationDate()?.getTime()).toBe(1_760_000_000_000)
        expect(doc.getModificationDate()?.getTime()).toBe(1_760_100_000_000)

        const preview = await PDFDocument.load(await render("PREVIEW", { response: null }), { updateMetadata: false })
        expect(preview.getKeywords()).toBe(`${TXID1} ${d}`)
        expect(preview.getModificationDate()).toBeUndefined()
    })

    it("embeds BesignJP, and BesignJPV only when vertical runs exist", async () => {
        const s = Buffer.from(executed).toString("latin1")
        expect(s).toContain("/BaseFont /BesignJP")
        expect(s).toContain("/BaseFont /BesignJPV")
        const docNoVertical = sampleDoc({ text: sampleDoc().text.filter((t) => t.orientation.kind !== "vertical") })
        const out = Buffer.from(await render("EXECUTED", { doc: docNoVertical })).toString("latin1")
        expect(out).toContain("/BaseFont /BesignJP")
        expect(out).not.toContain("/BaseFont /BesignJPV")
    })
})

describe("text rendering", () => {
    let back: ExtractResult
    beforeAll(async () => {
        back = await extractPdf(executed, { font: font(), assets: nodePdfjsAssets() })
    })

    it("round-trips horizontal TEXT runs through pdfjs extraction", () => {
        const src = sampleDoc().text.filter((t) => t.orientation.kind !== "vertical")
        for (const t of src) {
            const strip = (s: string) => s.replace(/ /g, "")
            const got = back.text.find((x) => x.page === t.page && strip(x.text) === strip(t.text))
            expect(got, t.text).toBeDefined()
            const g = got as TextRun
            expect(Math.abs(g.x_q - t.x_q), t.text).toBeLessThanOrEqual(1)
            expect(Math.abs(g.y_q - t.y_q), t.text).toBeLessThanOrEqual(1)
            expect(g.size_qq).toBe(t.size_qq)
            expect(g.orientation).toEqual(t.orientation)
        }
    })

    it("fits run widths with Tz (≥ 50 %) and Tc (≤ 0.5·s)", async () => {
        // The title has exactly its natural width: no adjustment.
        const title = back.text.find((x) => x.text === "業務委託契約書") as TextRun
        expect(title.width_q).toBe(1260)
        // 16 × 10.5 = 168pt natural, W = 60pt → Tz clamps at 50 % → 84pt.
        const squeezed = back.text.find((x) => x.text === "本契約は甲乙間の業務委託に関する") as TextRun
        expect(squeezed.width_q).toBe(840)
        const c = pageContent((await PDFDocument.load(executed, { updateMetadata: false })).getPages()[0] as PDFPage)
        // Title: q 100 Tz 0 Tc; squeeze: 50 Tz; '第1条（目的）' W = 120pt → Tc capped at 0.5·10.5.
        expect(c).toMatch(/q\n100 Tz\n0 Tc\nq\nBT/)
        expect(c).toMatch(/q\n50 Tz\n0 Tc\nq\nBT/)
        expect(c).toMatch(/q\n100 Tz\n5\.25 Tc\nq\nBT/)
    })

    it("draws vertical runs glyph by glyph with the vert-feature font", () => {
        const glyphs = back.text.filter((x) => x.page === 1 && ["縦", "書", "き"].includes(x.text))
        expect(glyphs.map((x) => x.text)).toEqual(["縦", "書", "き"])
        // y = y/10 − 0.88·s − i·adv with s = 12, adv = 36/3 = 12.
        expect(glyphs.map((x) => x.y_q)).toEqual([8000 - 106, 8000 - 106 - 120, 8000 - 106 - 240])
        for (const g of glyphs) expect(g.x_q + g.width_q / 2).toBeCloseTo(5500, -1)
    })

    it("renders text fills in #0F0F0F at the profile position", async () => {
        const doc = await PDFDocument.load(executed, { updateMetadata: false })
        const c = pageContent(doc.getPages()[0] as PDFPage)
        expect(c).toContain("0.058823529411764705 0.058823529411764705 0.058823529411764705 rg")
        const name = back.text.find((x) => x.text.replace(/ /g, "") === "株式会社テスト代表佐藤") as TextRun
        // auto size: min(12, 0.7·30) = 12 fits in 196pt → x = 72 + 2, baseline = 200 + (30 − 12)/2 + 2.4
        expect(name).toMatchObject({ x_q: 740, y_q: 2114, size_qq: 48 })
        const date = back.text.find((x) => x.text === "2026-10-11") as TextRun
        expect(date).toMatchObject({ x_q: 3020, y_q: 2120, size_qq: 40 }) // fixed 10pt
    })
})

describe("fills are clipped to their fields", () => {
    it("wraps every fill in q / field re W n / … / Q with round-capped ink", async () => {
        const doc = await PDFDocument.load(executed, { updateMetadata: false })
        const c = pageContent(doc.getPages()[0] as PDFPage)
        // Issuer signature field (72, 100, 150 × 60) — clip, then ink state, then strokes.
        expect(c).toMatch(
            /q\n72 100 150 60 re\nW\nn\n1\.2 w\n1 J\n1 j\n0 0 0 RG\n72 100 m\n102 140 l\n142 110 l\n222 160 l\nS\n152 130 m\n152 130 l\nS\nQ/,
        )
        // Issuer text field clip precedes its text.
        expect(c).toMatch(/q\n72 200 200 30 re\nW\nn\nq\nBT/)
        // Counterparty fills come after the issuer fills.
        expect(c.indexOf("300 100 150 60 re")).toBeGreaterThan(c.indexOf("72 200 200 30 re"))
        const page2 = pageContent(doc.getPages()[1] as PDFPage)
        // Stamp in #D7261E.
        expect(page2).toMatch(
            /q\n100 100 60 60 re\nW\nn\n1\.2 w\n1 J\n1 j\n0\.8431372549019608 0\.14901960784313725 0\.11764705882352941 RG\n/,
        )
    })

    it("keeps out-of-field ink inside the clip", async () => {
        const base = sampleDoc()
        const doc: Doc = {
            ...base,
            fills: [
                {
                    fieldIndex: 0,
                    kind: "strokes",
                    strokes: [
                        [
                            [-500, -500],
                            [5000, 5000],
                        ],
                    ],
                },
                base.fills[1] as Doc["fills"][number],
            ],
        }
        const out = await render("EXECUTED", { doc })
        const c = pageContent((await PDFDocument.load(out, { updateMetadata: false })).getPages()[0] as PDFPage)
        const block = /q\n72 100 150 60 re\nW\nn\n([\s\S]*?)\nQ/.exec(c)
        expect(block?.[1]).toContain("22 50 m\n572 600 l\nS")
    })
})

describe("watermarks", () => {
    const firstPageText = async (bytes: Uint8Array) => (await pageTexts(bytes))[0] as string

    it("is absent only for EXECUTED", async () => {
        const exec = await firstPageText(executed)
        for (const s of ["未締結", "プレビュー", "記録未確認", "辞退", "取り下げ"]) expect(exec).not.toContain(s)
        expect(await firstPageText(pending)).toContain("未締結")
    })

    it("uses the mode-specific ja/en string on every page", async () => {
        const cases: Array<[RenderMode, Locale, string]> = [
            ["PREVIEW", Locale.Ja, "プレビュー"],
            ["PREVIEW", Locale.En, "PREVIEW"],
            ["EXPIRED", Locale.Ja, "未締結"],
            ["SUBMITTED", Locale.En, "NOT EXECUTED"],
            ["LATE_ACCEPT", Locale.Ja, "未締結"],
            ["INVALID", Locale.En, "NOT EXECUTED"],
            ["EXECUTED_UNCONFIRMED", Locale.Ja, "記録未確認"],
            ["EXECUTED_UNCONFIRMED", Locale.En, "NOT VERIFIED"],
            ["DECLINED", Locale.Ja, "辞退"],
            ["CANCELLED", Locale.En, "CANCELLED"],
        ]
        for (const [mode, locale, text] of cases) {
            const base = sampleDoc()
            const doc: Doc = { ...base, meta: { ...base.meta, locale } }
            const texts = await pageTexts(await render(mode, { doc }))
            for (const [i, t] of texts.entries())
                expect(t.replace(/ /g, ""), `${mode} page ${i + 1}`).toContain(text.replace(/ /g, ""))
        }
    })

    // Both signatures are in and only the block is pending: the on-screen view
    // states that in words and must not cover the document with a watermark,
    // while the file offered for download keeps 「ブロック記録待ち」.
    it("omitAwaitingBlockWatermark drops only the EXECUTED_UNCONFIRMED watermark (on-screen view)", async () => {
        // The watermark is the only content drawn with opacity 0.25 (/ca 0.25).
        const hasWatermark = (b: Uint8Array) => /\/ca 0\.25/.test(Buffer.from(b).toString("latin1"))
        const base = sampleDoc()
        for (const locale of [Locale.Ja, Locale.En]) {
            const doc: Doc = { ...base, meta: { ...base.meta, locale } }
            const screen = await renderContractPdf(sampleInput("EXECUTED_UNCONFIRMED", { doc }), {
                font: font(),
                omitAwaitingBlockWatermark: true,
            })
            expect(hasWatermark(screen)).toBe(false)
            const file = await renderContractPdf(sampleInput("EXECUTED_UNCONFIRMED", { doc }), { font: font() })
            expect(hasWatermark(file)).toBe(true)
        }
        // Any other mode keeps its watermark even with the option set.
        const pend = await renderContractPdf(sampleInput("PENDING"), { font: font(), omitAwaitingBlockWatermark: true })
        expect(hasWatermark(pend)).toBe(true)
        expect(await firstPageText(pend)).toContain("未締結")
    })

    it("draws 48pt, 45°, gray 0.5, opacity 0.25", async () => {
        const doc = await PDFDocument.load(pending, { updateMetadata: false })
        const c = pageContent(doc.getPages()[0] as PDFPage)
        expect(c).toMatch(/\/GS-\d+ gs\nBT\n0\.5 0\.5 0\.5 rg\n\/[\w-]+ 48 Tf/)
        expect(c).toMatch(
            /0\.7071067811865476 0\.7071067811865475 -0\.7071067811865475 0\.7071067811865476 [\d.]+ [\d.]+ Tm/,
        )
        expect(Buffer.from(pending).toString("latin1")).toMatch(/\/ca 0\.25/)
    })
})

describe("certificate page", () => {
    it("lists the digest, signatures, parties and chain references (ja)", async () => {
        const texts = await pageTexts(executed)
        const cert = texts.slice(2).join("")
        const d = createHash("sha256").update(sampleContract().docBytes).digest("hex")
        expect(cert).toContain("契約証明書")
        expect(cert).toContain(d)
        expect(cert).toContain(TXID1)
        expect(cert).toContain(TXID2)
        expect(cert).toContain(Buffer.from(sampleContract().sigI).toString("hex").slice(0, 64))
        expect(cert).toContain(Buffer.from(sampleResponse().sigR).toString("hex").slice(0, 64))
        expect(cert).toContain("ブロック 1234567 に記録（リレー＋WhatsOnChain で確認）")
        expect(cert).toContain("自己申告")
        expect(cert).toContain("発行者申告・合意内容ではない")
        expect(cert).toContain("株式会社テスト")
        const fpLong = createHash("sha256")
            .update(sampleDoc().meta.issuerPub)
            .digest("hex")
            .slice(0, 20)
            .match(/.{4}/g)
            ?.join(" ")
        expect(cert).toContain(fpLong)
        expect(cert).toContain("締結 [EXECUTED]")
    })

    it("says 未承認 / Unconfirmed when h2 or inclusion2 is missing and uses English for locale 0", async () => {
        const ja = (await pageTexts(await render("PENDING", { response: null }))).slice(2).join("")
        expect(ja).toContain("未承認")
        expect(ja).toContain("未締結（相手の応答待ち） [PENDING]")
        expect(ja).toContain("期限")
        const base0 = sampleDoc()
        const noExpiry = (
            await pageTexts(
                await render("PENDING", { doc: { ...base0, meta: { ...base0.meta, expiresAt: 0 } }, response: null }),
            )
        )
            .slice(2)
            .join("")
        expect(noExpiry).not.toContain("期限")
        const base = sampleDoc()
        const enDoc: Doc = { ...base, meta: { ...base.meta, locale: Locale.En } }
        const en = (
            await pageTexts(await render("DECLINED", { doc: enDoc, response: sampleResponse(ResponseType.Decline) }))
        )
            .slice(2)
            .join("")
        expect(en).toContain("Contract certificate")
        expect(en).toContain("Decline (DECLINE)")
        expect(en).toContain("How to verify")
    })
})

describe("input validation", () => {
    it("rejects unsupported render profiles and inconsistent fills", async () => {
        const base = sampleDoc()
        const badProfile = { ...base, meta: { ...base.meta, renderProfile: 2 as unknown as 1 } }
        await expect(render("EXECUTED", { doc: badProfile })).rejects.toBeInstanceOf(RenderInputError)
        const badRef: Doc = { ...base, fills: [{ fieldIndex: 9, kind: "text", value: "x" }] }
        await expect(render("EXECUTED", { doc: badRef })).rejects.toMatchObject({ code: "BAD_FIELD_REF" })
        const badKind: Doc = {
            ...base,
            fills: [
                {
                    fieldIndex: 1,
                    kind: "strokes",
                    strokes: [
                        [
                            [0, 0],
                            [1, 1],
                        ],
                    ],
                },
            ],
        }
        await expect(render("EXECUTED", { doc: badKind })).rejects.toMatchObject({ code: "FILL_KIND_MISMATCH" })
        const wrongAssignee: Doc = { ...base, fills: [{ fieldIndex: 3, kind: "text", value: "2026-01-01" }] }
        await expect(render("EXECUTED", { doc: wrongAssignee })).rejects.toMatchObject({ code: "BAD_FIELD_REF" })
        const badPage: Doc = { ...base, text: [{ ...(base.text[0] as TextRun), page: 3 }] }
        await expect(render("EXECUTED", { doc: badPage })).rejects.toMatchObject({ code: "BAD_PAGE_REF" })
    })
})

describe("profile helpers", () => {
    it("fitRunSpacing follows the Tz / Tc rules with fixed rounding", () => {
        expect(fitRunSpacing(0, 10, 3, 10)).toEqual([100, 0])
        expect(fitRunSpacing(10, 0, 3, 10)).toEqual([100, 0])
        expect(fitRunSpacing(30, 60, 3, 10)).toEqual([50, 0])
        expect(fitRunSpacing(20, 60, 3, 10)).toEqual([50, 0]) // clamped
        expect(fitRunSpacing(40, 60, 3, 10)).toEqual([66.67, 0])
        expect(fitRunSpacing(70, 60, 4, 10)).toEqual([100, 3.333])
        expect(fitRunSpacing(100, 60, 3, 10)).toEqual([100, 5]) // min(20, 0.5·s)
        expect(fitRunSpacing(100, 60, 1, 10)).toEqual([100, 0]) // n = 1
        expect(fitRunSpacing(60, 60, 3, 10)).toEqual([100, 0])
    })

    it("layoutTextFill shrinks in 0.25pt steps down to 6pt", () => {
        const w = (t: string, s: number) => [...t].length * s // 1 em per character
        const field = { x_q: 100, y_q: 200, w_q: 1000, h_q: 300, fontSize_qq: 0 }
        // avail = 96pt; start = min(12, 21) = 12; 10 chars → 12·10 = 120 > 96 → 9.5 → 95 ≤ 96.
        expect(layoutTextFill(w, field, "abcdefghij")).toMatchObject({ size: 9.5, x: 12, fits: true })
        // 30 chars never fit: 6pt floor, fits = false.
        expect(layoutTextFill(w, field, "x".repeat(30))).toMatchObject({ size: 6, fits: false })
        // Fixed size (fontSize_qq 40 → 10pt), baseline = 20 + (30 − 10)/2 + 2.
        expect(layoutTextFill(w, { ...field, fontSize_qq: 40 }, "abc")).toEqual({
            size: 10,
            x: 12,
            baseline: 32,
            fits: true,
        })
        // Small field: start = 0.7·h below 6 is used as is.
        expect(layoutTextFill(w, { ...field, h_q: 50 }, "x".repeat(50)).size).toBeCloseTo(3.5)
    })
})

describe("renderModeForStatus", () => {
    it("maps §6 states to render modes", () => {
        expect(renderModeForStatus("EXECUTED", 1, "CONFIRMED_2SRC")).toBe("EXECUTED")
        expect(renderModeForStatus("EXECUTED", 3, "RELAY_ONLY")).toBe("EXECUTED")
        expect(renderModeForStatus("EXECUTED", 2, "MOCK")).toBe("EXECUTED")
        // Executed without waiting for a block; only a FAILED inclusion holds it back.
        expect(renderModeForStatus("EXECUTED", 0, null)).toBe("EXECUTED")
        expect(renderModeForStatus("EXECUTED", 0, "CONFIRMED_2SRC")).toBe("EXECUTED")
        expect(renderModeForStatus("EXECUTED", 5, null)).toBe("EXECUTED")
        expect(renderModeForStatus("EXECUTED", 5, "FAILED")).toBe("EXECUTED_UNCONFIRMED")
        for (const s of ["PENDING", "EXPIRED", "SUBMITTED", "LATE_ACCEPT", "DECLINED", "CANCELLED"] as const) {
            expect(renderModeForStatus(s, 0, null)).toBe(s)
        }
        for (const s of ["NOT_A_CONTRACT", "INVALID", "INVALID_RESPONSE"] as const)
            expect(renderModeForStatus(s, 0, null)).toBe("INVALID")
        for (const s of ["BAD_ID", "NOT_FOUND", "UNAVAILABLE", "NOT_A_PARTY"] as const)
            expect(renderModeForStatus(s, 0, null)).toBeNull()
    })
})

describe("fill bookkeeping", () => {
    it("accepts a DECLINE response without fills and an issuer-only Doc", async () => {
        const out = await render("DECLINED", { response: sampleResponse(ResponseType.Decline) })
        expect(out.length).toBeGreaterThan(1000)
        const base = sampleDoc()
        const minimal: Doc = {
            ...base,
            fields: [
                {
                    type: FieldType.Signature,
                    assignee: Party.Issuer,
                    page: 1,
                    x_q: 100,
                    y_q: 100,
                    w_q: 400,
                    h_q: 200,
                    fontSize_qq: 0,
                    required: true,
                    label: "",
                },
            ],
            fills: [
                {
                    fieldIndex: 0,
                    kind: "strokes",
                    strokes: [
                        [
                            [0, 0],
                            [400, 200],
                        ],
                    ],
                },
            ],
            graphics: [],
        }
        const out2 = await render("PREVIEW", { doc: minimal, response: null })
        expect(Buffer.from(out2).toString("latin1").startsWith("%PDF-")).toBe(true)
    })
})
