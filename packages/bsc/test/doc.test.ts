import { describe, expect, it } from "vitest"
import {
    ByteWriter,
    bytesEqual,
    type CodecResult,
    checkGraphic,
    checkTextRun,
    type Doc,
    decodeDoc,
    encodeDoc,
    type FieldType,
    GraphicKind,
    type Party,
    TAG_FIELDS,
    TAG_FILLS,
    TAG_GRAPHICS,
    TAG_META,
    TAG_PAGES,
    TAG_SOURCE,
    TAG_TEXT,
    type TextRun,
    textBoxProblem,
    utf8Encode,
    type ValidationRule,
    validateDoc,
    writeStr,
    writeSv,
    writeUv,
} from "../src/index"
import {
    A4,
    bytesOf,
    counterpartyPub,
    issuerPub,
    joinSections,
    minimalDoc,
    replaceSection,
    sampleDoc,
    sampleFields,
    sampleIssuerFills,
    sectionBody,
    splitSections,
    uv,
} from "./helpers"

function enc(doc: Doc): Uint8Array {
    const r = encodeDoc(doc)
    if (!r.ok) throw new Error(`encode failed: ${r.error.rule} ${r.error.path} ${r.error.message}`)
    return r.value
}

function expectRule<T>(r: CodecResult<T>, rule: ValidationRule, pathPart?: string): void {
    expect(r.ok, "expected failure").toBe(false)
    if (!r.ok) {
        expect(r.error.rule, `${r.error.path}: ${r.error.message}`).toBe(rule)
        if (pathPart !== undefined) expect(r.error.path).toContain(pathPart)
    }
}

const valid = enc(sampleDoc())

describe("Doc round trip and canonicality", () => {
    it("round-trips the feature-rich sample", () => {
        const d = decodeDoc(valid)
        expect(d.ok).toBe(true)
        if (!d.ok) return
        expect(d.value).toEqual(sampleDoc())
        expect(bytesEqual(enc(d.value), valid)).toBe(true)
    })

    it("round-trips the minimal Doc (empty TEXT/FIELDS/FILLS, no GRAPHICS section)", () => {
        const bytes = enc(minimalDoc())
        const tags = splitSections(bytes).sections.map((s) => s.tag)
        expect(tags).toEqual([TAG_META, TAG_SOURCE, TAG_PAGES, TAG_TEXT, TAG_FIELDS, TAG_FILLS])
        expect(Array.from(sectionBody(bytes, TAG_TEXT))).toEqual([0, 0])
        expect(Array.from(sectionBody(bytes, TAG_FIELDS))).toEqual([0])
        expect(Array.from(sectionBody(bytes, TAG_FILLS))).toEqual([0])
        const d = decodeDoc(bytes)
        expect(d.ok && bytesEqual(enc(d.value), bytes)).toBe(true)
    })

    it("is deterministic", () => {
        expect(bytesEqual(enc(sampleDoc()), enc(sampleDoc()))).toBe(true)
    })

    it("encodes TEXT with a sorted size table, deltas and concatenated text", () => {
        const runs: TextRun[] = [
            {
                page: 1,
                x_q: 100,
                y_q: 200,
                size_qq: 48,
                width_q: 10,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "A",
            },
            {
                page: 1,
                x_q: 90,
                y_q: 250,
                size_qq: 16,
                width_q: 10,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: true,
                text: "あ",
            },
            {
                page: 2,
                x_q: 5,
                y_q: 6,
                size_qq: 48,
                width_q: 7,
                orientation: { kind: "angle", angle_dd: 10 },
                boldGuess: false,
                text: "z",
            },
        ]
        const bytes = enc(minimalDoc({ pages: [A4, A4], text: runs }))
        const body = sectionBody(bytes, TAG_TEXT)
        const w = new ByteWriter()
        writeUv(w, 2)
        writeUv(w, 16)
        writeUv(w, 48)
        writeUv(w, 3)
        // run 0: page 1 (delta 0), origin from (0,0)
        writeUv(w, 0)
        writeSv(w, 100)
        writeSv(w, 200)
        writeUv(w, 1)
        writeUv(w, 10)
        writeUv(w, 0)
        writeUv(w, 1)
        // run 1: same page, delta from run 0
        writeUv(w, 0)
        writeSv(w, -10)
        writeSv(w, 50)
        writeUv(w, 0)
        writeUv(w, 10)
        writeUv(w, 4)
        writeUv(w, 3)
        // run 2: page 2, origin restarts at (0,0), angle flag + angle_dd
        writeUv(w, 1)
        writeSv(w, 5)
        writeSv(w, 6)
        writeUv(w, 1)
        writeUv(w, 7)
        writeUv(w, 8)
        writeUv(w, 10)
        writeUv(w, 1)
        w.bytes(utf8Encode("Aあz"))
        expect(Array.from(body)).toEqual(Array.from(w.toBytes()))
    })

    it("encodes GRAPHICS deltas relative to the previous (x1,y1), restarting on page change", () => {
        const bytes = enc(
            minimalDoc({
                pages: [A4, A4],
                graphics: [
                    { page: 1, kind: GraphicKind.Line, x1_q: 10, y1_q: 20, x2_q: 30, y2_q: 20, strokeW_q: 3 },
                    { page: 1, kind: GraphicKind.FilledRect, x1_q: 5, y1_q: 25, x2_q: 6, y2_q: 26, gray: 0 },
                    {
                        page: 2,
                        kind: GraphicKind.StrokedRect,
                        x1_q: 1,
                        y1_q: 2,
                        x2_q: 3,
                        y2_q: 4,
                        strokeW_q: 50,
                    },
                ],
            }),
        )
        const w = new ByteWriter()
        writeUv(w, 3)
        writeUv(w, 0)
        w.u8(1)
        writeSv(w, 10)
        writeSv(w, 20)
        writeSv(w, 20)
        writeSv(w, 0)
        writeUv(w, 3)
        writeUv(w, 0)
        w.u8(3)
        writeSv(w, -5)
        writeSv(w, 5)
        writeSv(w, 1)
        writeSv(w, 1)
        w.u8(0)
        writeUv(w, 1)
        w.u8(2)
        writeSv(w, 1)
        writeSv(w, 2)
        writeSv(w, 2)
        writeSv(w, 2)
        writeUv(w, 50)
        expect(Array.from(sectionBody(bytes, TAG_GRAPHICS))).toEqual(Array.from(w.toBytes()))
    })

    it("encodes Fills strokes as field-local deltas", () => {
        const bytes = enc(sampleDoc())
        const body = sectionBody(bytes, TAG_FILLS)
        const w = new ByteWriter()
        writeUv(w, 3)
        writeUv(w, 0)
        w.u8(2)
        writeUv(w, 2)
        writeUv(w, 4)
        writeSv(w, 10)
        writeSv(w, 20)
        writeSv(w, 90)
        writeSv(w, 180)
        writeSv(w, 200)
        writeSv(w, -50)
        writeSv(w, 900)
        writeSv(w, 250)
        writeUv(w, 2)
        writeSv(w, 600)
        writeSv(w, 0)
        writeSv(w, 0)
        writeSv(w, 0)
        writeUv(w, 1)
        w.u8(1)
        writeStr(w, "株式会社テスト")
        writeUv(w, 2)
        w.u8(1)
        writeStr(w, "2024-02-29")
        expect(Array.from(body)).toEqual(Array.from(w.toBytes()))
    })
})

describe("strict decoding — rule 1 FRAME", () => {
    it("rejects trailing bytes after the last section", () => {
        expectRule(decodeDoc(bytesOf(valid, 0x00)), "FRAME")
    })

    it("rejects a wrong Doc version", () => {
        const b = valid.slice()
        b[0] = 2
        expectRule(decodeDoc(b), "FRAME", "version")
    })

    it("rejects a truncated Doc", () => {
        for (const cut of [0, 1, 5, valid.length - 1]) expect(decodeDoc(valid.slice(0, cut)).ok).toBe(false)
    })

    it("rejects unknown, duplicate and out-of-order tags", () => {
        const { version, sections } = splitSections(valid)
        expectRule(decodeDoc(joinSections(version, [...sections, { tag: 0x08, body: new Uint8Array(0) }])), "FRAME")
        expectRule(decodeDoc(joinSections(version, [{ tag: 0x00, body: new Uint8Array(0) }, ...sections])), "FRAME")
        const dup = [...sections]
        dup.splice(1, 0, sections[0]!)
        expectRule(decodeDoc(joinSections(version, dup)), "FRAME")
        const swapped = [...sections]
        ;[swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!]
        expectRule(decodeDoc(joinSections(version, swapped)), "FRAME")
    })

    it("rejects a missing required section", () => {
        const { version, sections } = splitSections(valid)
        for (const tag of [TAG_META, TAG_SOURCE, TAG_PAGES, TAG_TEXT, TAG_FIELDS, TAG_FILLS]) {
            expectRule(
                decodeDoc(
                    joinSections(
                        version,
                        sections.filter((s) => s.tag !== tag),
                    ),
                ),
                "FRAME",
            )
        }
    })

    it("rejects a section body that is not consumed exactly", () => {
        const src = sectionBody(valid, TAG_SOURCE)
        expectRule(decodeDoc(replaceSection(valid, TAG_SOURCE, bytesOf(src, 0x00))), "FRAME", "source")
        expect(decodeDoc(replaceSection(valid, TAG_SOURCE, src.slice(0, src.length - 1))).ok).toBe(false)
    })

    it("rejects a section length that runs past the end", () => {
        const b = bytesOf(valid.slice(0, valid.length - 3))
        expect(decodeDoc(b).ok).toBe(false)
    })

    it("rejects Σ textLen not matching the TEXT section remainder", () => {
        const body = sectionBody(valid, TAG_TEXT)
        expectRule(decodeDoc(replaceSection(valid, TAG_TEXT, bytesOf(body, 0x41))), "FRAME", "text")
    })

    it("rejects a GRAPHICS section with zero elements (must be omitted)", () => {
        const b = replaceSection(enc(minimalDoc()), TAG_GRAPHICS, uv(0))
        expectRule(decodeDoc(b), "RANGE", "graphics")
    })
})

/** Build a single-page Doc whose TEXT section is replaced by raw bytes. */
function withText(body: Uint8Array): Uint8Array {
    return replaceSection(enc(minimalDoc()), TAG_TEXT, body)
}

function textBody(
    sizes: number[],
    runs: Array<{
        pd?: number
        dx: number
        dy: number
        si: number
        w: number
        flags: number
        angle?: number
        t: string
    }>,
): Uint8Array {
    const w = new ByteWriter()
    writeUv(w, sizes.length)
    for (const s of sizes) writeUv(w, s)
    writeUv(w, runs.length)
    for (const r of runs) {
        writeUv(w, r.pd ?? 0)
        writeSv(w, r.dx)
        writeSv(w, r.dy)
        writeUv(w, r.si)
        writeUv(w, r.w)
        writeUv(w, r.flags)
        if (r.angle !== undefined) writeUv(w, r.angle)
        writeUv(w, utf8Encode(r.t).length)
    }
    for (const r of runs) w.bytes(utf8Encode(r.t))
    return w.toBytes()
}

describe("strict decoding — rule 2 RANGE", () => {
    const run = { dx: 100, dy: 100, si: 0, w: 100, flags: 0, t: "a" }

    it("accepts a hand-built valid TEXT body", () => {
        expect(decodeDoc(withText(textBody([48], [run]))).ok).toBe(true)
    })

    it("rejects META locale / renderProfile out of range", () => {
        const meta = sectionBody(valid, TAG_META)
        // anchor (36) is last; renderProfile uv (1 byte) before it; locale u8 before that.
        const loc = meta.length - 36 - 2
        const m1 = meta.slice()
        m1[loc] = 2
        expectRule(decodeDoc(replaceSection(valid, TAG_META, m1)), "RANGE", "meta.locale")
        const m2 = meta.slice()
        m2[loc + 1] = 2
        expectRule(decodeDoc(replaceSection(valid, TAG_META, m2)), "RANGE", "meta.renderProfile")
    })

    it("rejects invalid or identical party keys", () => {
        expectRule(
            encodeDoc(sampleDoc({ meta: { ...sampleDoc().meta, counterpartyPub: issuerPub } })),
            "RANGE",
            "counterpartyPub",
        )
        const meta = sectionBody(valid, TAG_META)
        const titleLen = meta[0]!
        const off = 1 + titleLen + uv(sampleDoc().meta.createdAt).length // issuerPub offset
        const bad = meta.slice()
        bad[off] = 0x04
        expectRule(decodeDoc(replaceSection(valid, TAG_META, bad)), "RANGE", "issuerPub")
        const same = meta.slice()
        same.set(meta.slice(off, off + 33), off + 33)
        expectRule(decodeDoc(replaceSection(valid, TAG_META, same)), "RANGE", "counterpartyPub")
    })

    it("rejects page counts and dimensions out of range", () => {
        expectRule(decodeDoc(replaceSection(valid, TAG_PAGES, uv(0))), "RANGE", "pages")
        const w = new ByteWriter()
        writeUv(w, 501)
        for (let i = 0; i < 501; i++) {
            writeUv(w, 100)
            writeUv(w, 100)
        }
        expectRule(decodeDoc(replaceSection(valid, TAG_PAGES, w.toBytes())), "RANGE", "pages")
        expectRule(
            decodeDoc(replaceSection(enc(minimalDoc()), TAG_PAGES, bytesOf(uv(1), uv(0), uv(10)))),
            "RANGE",
            "pages",
        )
    })

    it("rejects size table violations", () => {
        expectRule(decodeDoc(withText(textBody([15], [run]))), "RANGE", "sizes")
        expectRule(decodeDoc(withText(textBody([1601], [run]))), "RANGE", "sizes")
        expectRule(decodeDoc(withText(textBody([48, 48], [run]))), "RANGE", "sizes")
        expectRule(decodeDoc(withText(textBody([60, 48], [run]))), "RANGE", "sizes")
        // canonical: an unused size is rejected
        expectRule(decodeDoc(withText(textBody([48, 60], [run]))), "RANGE", "sizes[1]")
        const many = new ByteWriter()
        writeUv(many, 257)
        expectRule(decodeDoc(withText(many.toBytes())), "RANGE", "nSizes")
    })

    it("rejects nRuns > 200000 before reading runs", () => {
        expectRule(decodeDoc(withText(bytesOf(uv(0), uv(200_001)))), "RANGE", "nRuns")
    })

    it("rejects undefined flag bits and invalid flag combinations", () => {
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x20 }]))), "RANGE", "flags")
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x08 | 0x01, angle: 0 }]))), "RANGE", "flags")
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x10 | 0x02 }]))), "RANGE", "flags")
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x10 | 0x08, angle: 0 }]))), "RANGE", "flags")
        expect(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x10 | 0x04, dx: 1000, dy: 1000 }]))).ok).toBe(true)
    })

    it("rejects angle_dd > 3599 and textLen = 0", () => {
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x08, angle: 3600 }]))), "RANGE", "angle_dd")
        expect(decodeDoc(withText(textBody([48], [{ ...run, flags: 0x08, angle: 3599, dx: 1000, dy: 1000 }]))).ok).toBe(
            true,
        )
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, t: "" }]))), "RANGE", "textLen")
    })

    it("rejects graphics kind / strokeW out of range", () => {
        const g = (kind: number, tail: Uint8Array) => bytesOf(uv(1), uv(0), kind, uv(20), uv(20), uv(20), uv(20), tail)
        const base = enc(minimalDoc())
        expect(decodeDoc(replaceSection(base, TAG_GRAPHICS, g(1, uv(1)))).ok).toBe(true)
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, g(4, uv(1)))), "RANGE", "kind")
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, g(0, uv(1)))), "RANGE", "kind")
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, g(1, uv(0)))), "RANGE", "strokeW")
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, g(2, uv(51)))), "RANGE", "strokeW")
        const many = new ByteWriter()
        writeUv(many, 20_001)
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, many.toBytes())), "RANGE", "graphics.n")
    })

    it("rejects graphics shape violations", () => {
        const base = minimalDoc()
        expectRule(
            encodeDoc({
                ...base,
                graphics: [{ page: 1, kind: GraphicKind.Line, x1_q: 5, y1_q: 5, x2_q: 5, y2_q: 5, strokeW_q: 1 }],
            }),
            "RANGE",
        )
        expectRule(
            encodeDoc({
                ...base,
                graphics: [
                    {
                        page: 1,
                        kind: GraphicKind.StrokedRect,
                        x1_q: 5,
                        y1_q: 5,
                        x2_q: 6,
                        y2_q: 5,
                        strokeW_q: 1,
                    },
                ],
            }),
            "RANGE",
        )
        expectRule(
            encodeDoc({
                ...base,
                graphics: [{ page: 1, kind: GraphicKind.FilledRect, x1_q: 5, y1_q: 5, x2_q: 4, y2_q: 9, gray: 1 }],
            }),
            "RANGE",
        )
        expectRule(
            encodeDoc({
                ...base,
                graphics: [{ page: 1, kind: GraphicKind.FilledRect, x1_q: 5, y1_q: 5, x2_q: 6, y2_q: 6, gray: 256 }],
            }),
            "RANGE",
        )
    })

    it("rejects field enumerations out of range", () => {
        const field = (type: number, assignee: number, required: number, fs = 0) =>
            bytesOf(uv(1), type, assignee, uv(1), uv(10), uv(10), uv(100), uv(100), uv(fs), required, uv(0))
        const base = enc(minimalDoc())
        expect(decodeDoc(replaceSection(base, TAG_FIELDS, field(2, 0, 0))).ok).toBe(true)
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(5, 0, 0))), "RANGE", "type")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(0, 0, 0))), "RANGE", "type")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(2, 2, 0))), "RANGE", "assignee")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(2, 0, 2))), "RANGE", "required")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(2, 0, 0, 15))), "RANGE", "fontSize")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(2, 0, 0, 1601))), "RANGE", "fontSize")
        expect(decodeDoc(replaceSection(base, TAG_FIELDS, field(3, 0, 0, 1600))).ok).toBe(true)
        const many = new ByteWriter()
        writeUv(many, 501)
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, many.toBytes())), "RANGE", "fields.n")
    })

    it("rejects field w/h < 40", () => {
        const f = { ...sampleFields[1]!, w_q: 39 }
        expectRule(encodeDoc(sampleDoc({ fields: [sampleFields[0]!, f, sampleFields[2]!] })), "RANGE", "w_q")
    })

    it("rejects a fill kind other than 1/2", () => {
        const body = bytesOf(uv(1), uv(1), 3)
        expectRule(decodeDoc(replaceSection(valid, TAG_FILLS, body)), "RANGE", "kind")
    })

    it("rejects runs out of page order and deltas outside sv", () => {
        const d = sampleDoc()
        const runs = [...d.text]
        ;[runs[6], runs[7]] = [runs[7]!, runs[6]!]
        expectRule(encodeDoc({ ...d, text: runs }), "RANGE", "page")
        const huge = { w_q: 2 ** 33, h_q: 100 }
        const r1: TextRun = {
            page: 1,
            x_q: 0,
            y_q: 0,
            size_qq: 16,
            width_q: 10,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: "a",
        }
        const r2: TextRun = { ...r1, x_q: 2 ** 32 }
        expectRule(encodeDoc(minimalDoc({ pages: [huge], text: [r1, r2] })), "RANGE", "origin")
    })

    it("rejects more than 256 distinct sizes on encode", () => {
        const runs: TextRun[] = []
        for (let i = 0; i < 257; i++) {
            runs.push({
                page: 1,
                x_q: 10,
                y_q: 10,
                size_qq: 16 + i,
                width_q: 1,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "x",
            })
        }
        expectRule(encodeDoc(minimalDoc({ text: runs })), "RANGE", "size_qq")
    })
})

describe("strict decoding — rule 3 PAGE_REF", () => {
    const run = { dx: 100, dy: 100, si: 0, w: 100, flags: 0, t: "a" }

    it("rejects cumulative TEXT page beyond PAGES.count", () => {
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, pd: 1 }]))), "PAGE_REF", "page")
    })

    it("rejects sizeIdx ≥ nSizes", () => {
        expectRule(decodeDoc(withText(textBody([48], [{ ...run, si: 1 }]))), "PAGE_REF", "sizeIdx")
    })

    it("rejects GRAPHICS / FIELDS page references", () => {
        const base = enc(minimalDoc())
        expectRule(
            decodeDoc(replaceSection(base, TAG_GRAPHICS, bytesOf(uv(1), uv(1), 1, uv(2), uv(2), uv(2), uv(2), uv(1)))),
            "PAGE_REF",
        )
        const field = (page: number) =>
            bytesOf(uv(1), 2, 0, uv(page), uv(10), uv(10), uv(100), uv(100), uv(0), 0, uv(0))
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(0))), "PAGE_REF")
        expectRule(decodeDoc(replaceSection(base, TAG_FIELDS, field(2))), "PAGE_REF")
    })

    it("rejects model page 0", () => {
        const r: TextRun = {
            page: 0,
            x_q: 1,
            y_q: 1,
            size_qq: 16,
            width_q: 1,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text: "a",
        }
        expectRule(encodeDoc(minimalDoc({ text: [r] })), "PAGE_REF")
    })
})

describe("rule 4 TEXT_BOX", () => {
    const page = { w_q: 1000, h_q: 1000 }
    const base: TextRun = {
        page: 1,
        x_q: 0,
        y_q: 0,
        size_qq: 16,
        width_q: 100,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text: "a",
    }

    it("checks all four corners for each quarter rotation (exact, doubled integers)", () => {
        // sz = 16·5/2 = 40 q
        expect(textBoxProblem({ ...base, x_q: 900, y_q: 960 }, page)).toBeNull()
        expect(textBoxProblem({ ...base, x_q: 901, y_q: 960 }, page)).not.toBeNull()
        expect(textBoxProblem({ ...base, x_q: 900, y_q: 961 }, page)).not.toBeNull()
        const k1 = { ...base, orientation: { kind: "quarter", k: 1 } as const }
        expect(textBoxProblem({ ...k1, x_q: 40, y_q: 900 }, page)).toBeNull()
        expect(textBoxProblem({ ...k1, x_q: 39, y_q: 900 }, page)).not.toBeNull()
        expect(textBoxProblem({ ...k1, x_q: 40, y_q: 901 }, page)).not.toBeNull()
        const k2 = { ...base, orientation: { kind: "quarter", k: 2 } as const }
        expect(textBoxProblem({ ...k2, x_q: 100, y_q: 40 }, page)).toBeNull()
        expect(textBoxProblem({ ...k2, x_q: 99, y_q: 40 }, page)).not.toBeNull()
        expect(textBoxProblem({ ...k2, x_q: 100, y_q: 39 }, page)).not.toBeNull()
        const k3 = { ...base, orientation: { kind: "quarter", k: 3 } as const }
        expect(textBoxProblem({ ...k3, x_q: 960, y_q: 100 }, page)).toBeNull()
        expect(textBoxProblem({ ...k3, x_q: 961, y_q: 100 }, page)).not.toBeNull()
        expect(textBoxProblem({ ...k3, x_q: 960, y_q: 99 }, page)).not.toBeNull()
    })

    it("handles half-q sizes with doubled comparison (size_qq odd)", () => {
        const r = { ...base, size_qq: 17, x_q: 0 } // sz = 42.5 q
        expect(textBoxProblem({ ...r, y_q: 957 }, page)).toBeNull() // 957 + 42.5 = 999.5
        expect(textBoxProblem({ ...r, y_q: 958 }, page)).not.toBeNull() // 1000.5
    })

    it("vertical writing: u points down, v points right", () => {
        const v = { ...base, orientation: { kind: "vertical" } as const }
        expect(textBoxProblem({ ...v, x_q: 960, y_q: 100 }, page)).toBeNull()
        expect(textBoxProblem({ ...v, x_q: 961, y_q: 100 }, page)).not.toBeNull()
        expect(textBoxProblem({ ...v, x_q: 0, y_q: 99 }, page)).not.toBeNull()
    })

    it("arbitrary angles get ±1 q tolerance; quarter rotations do not", () => {
        const a90 = { ...base, orientation: { kind: "angle", angle_dd: 900 } as const, y_q: 500 }
        expect(textBoxProblem({ ...a90, x_q: 40 }, page)).toBeNull()
        expect(textBoxProblem({ ...a90, x_q: 39 }, page)).toBeNull() // corner at −1 q: tolerated
        expect(textBoxProblem({ ...a90, x_q: 38 }, page)).not.toBeNull() // −2 q
        const k1 = { ...base, orientation: { kind: "quarter", k: 1 } as const, y_q: 500 }
        expect(textBoxProblem({ ...k1, x_q: 39 }, page)).not.toBeNull()
        const a45 = { ...base, orientation: { kind: "angle", angle_dd: 450 } as const }
        expect(textBoxProblem({ ...a45, x_q: 400, y_q: 400 }, page)).toBeNull()
        expect(textBoxProblem({ ...a45, x_q: 950, y_q: 400 }, page)).not.toBeNull()
    })

    it("uses exact arithmetic for very large pages", () => {
        const big = { w_q: 2 ** 52, h_q: 2 ** 52 }
        const r = { ...base, x_q: 2 ** 52 - 100, y_q: 0, width_q: 100 }
        expect(textBoxProblem(r, big)).toBeNull()
        expect(textBoxProblem({ ...r, width_q: 101 }, big)).not.toBeNull()
    })

    it("rejects an out-of-page run when decoding", () => {
        const body = textBody([48], [{ dx: 5900, dy: 100, si: 0, w: 100, flags: 0, t: "a" }])
        expectRule(decodeDoc(withText(body)), "TEXT_BOX")
    })

    it("checkTextRun is usable standalone (extractor filtering)", () => {
        expect(checkTextRun({ ...base, x_q: 10, y_q: 10 }, [page])).toBeNull()
        expect(checkTextRun({ ...base, x_q: 990, y_q: 10 }, [page])?.rule).toBe("TEXT_BOX")
        expect(checkTextRun({ ...base, text: "a\u0007" }, [page])?.rule).toBe("CHARS")
    })
})

describe("rule 5 GRAPHICS_BOUNDS", () => {
    it("rejects end points outside the page", () => {
        const pages = [{ w_q: 100, h_q: 100 }]
        expect(
            checkGraphic(
                { page: 1, kind: GraphicKind.Line, x1_q: 0, y1_q: 0, x2_q: 100, y2_q: 100, strokeW_q: 1 },
                pages,
            ),
        ).toBeNull()
        expect(
            checkGraphic(
                { page: 1, kind: GraphicKind.Line, x1_q: 0, y1_q: 0, x2_q: 101, y2_q: 100, strokeW_q: 1 },
                pages,
            )?.rule,
        ).toBe("GRAPHICS_BOUNDS")
        expect(
            checkGraphic(
                { page: 1, kind: GraphicKind.Line, x1_q: -1, y1_q: 0, x2_q: 10, y2_q: 10, strokeW_q: 1 },
                pages,
            )?.rule,
        ).toBe("GRAPHICS_BOUNDS")
        const base = enc(minimalDoc())
        const body = bytesOf(uv(1), uv(0), 1, uv(10), uv(10), uv(20_000), uv(0), uv(1))
        expectRule(decodeDoc(replaceSection(base, TAG_GRAPHICS, body)), "GRAPHICS_BOUNDS")
    })
})

describe("rule 6 FIELD_BOUNDS", () => {
    it("rejects rectangles leaving the page", () => {
        const f = { ...sampleFields[3]!, x_q: A4.w_q - 1199 }
        expectRule(
            encodeDoc(sampleDoc({ fields: [...sampleFields.slice(0, 3), f, ...sampleFields.slice(4)] })),
            "FIELD_BOUNDS",
        )
        const g = { ...sampleFields[3]!, y_q: A4.h_q - 399 }
        expectRule(
            encodeDoc(sampleDoc({ fields: [...sampleFields.slice(0, 3), g, ...sampleFields.slice(4)] })),
            "FIELD_BOUNDS",
        )
        const ok = { ...sampleFields[3]!, x_q: A4.w_q - 1200, y_q: A4.h_q - 400 }
        expect(encodeDoc(sampleDoc({ fields: [...sampleFields.slice(0, 3), ok, ...sampleFields.slice(4)] })).ok).toBe(
            true,
        )
    })

    it("requires fontSize_qq = 0 for signature/stamp", () => {
        const f = { ...sampleFields[4]!, fontSize_qq: 40 }
        expectRule(
            encodeDoc(sampleDoc({ fields: [...sampleFields.slice(0, 4), f, sampleFields[5]!] })),
            "FIELD_BOUNDS",
            "fontSize",
        )
    })
})

describe("rule 7 FILL", () => {
    const doc = sampleDoc()
    const fills = sampleIssuerFills

    it("rejects unsorted / duplicate fieldIndex", () => {
        expectRule(encodeDoc({ ...doc, fills: [fills[1]!, fills[0]!, fills[2]!] }), "FILL", "fieldIndex")
        expectRule(encodeDoc({ ...doc, fills: [fills[0]!, fills[0]!, fills[2]!] }), "FILL", "fieldIndex")
    })

    it("rejects fills for the other party and unknown fields", () => {
        expectRule(
            encodeDoc({ ...doc, fills: [...fills, { fieldIndex: 5, kind: "text", value: "x" }] }),
            "FILL",
            "fieldIndex",
        )
        expectRule(
            encodeDoc({ ...doc, fills: [...fills, { fieldIndex: 6, kind: "text", value: "x" }] }),
            "FILL",
            "fieldIndex",
        )
    })

    it("rejects kind/type mismatch", () => {
        expectRule(
            encodeDoc({
                ...doc,
                fills: [{ fieldIndex: 0, kind: "text", value: "x" }, fills[1]!, fills[2]!],
            }),
            "FILL",
            "kind",
        )
        expectRule(
            encodeDoc({
                ...doc,
                fills: [
                    fills[0]!,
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
                    fills[2]!,
                ],
            }),
            "FILL",
            "kind",
        )
    })

    it("rejects invalid date values", () => {
        for (const v of [
            "2023-02-29",
            "2024-13-01",
            "2024-00-10",
            "2024-04-31",
            "24-01-01",
            "2024-1-01",
            "0000-01-01",
            "２０２４-01-01",
            "2024-01-01 ",
        ]) {
            expectRule(
                encodeDoc({
                    ...doc,
                    fills: [fills[0]!, fills[1]!, { fieldIndex: 2, kind: "text", value: v }],
                }),
                "FILL",
            )
        }
        expect(
            encodeDoc({
                ...doc,
                fills: [fills[0]!, fills[1]!, { fieldIndex: 2, kind: "text", value: "2000-02-29" }],
            }).ok,
        ).toBe(true)
        expectRule(
            encodeDoc({
                ...doc,
                fills: [fills[0]!, fills[1]!, { fieldIndex: 2, kind: "text", value: "1900-02-29" }],
            }),
            "FILL",
        )
    })

    it("rejects text value length and characters", () => {
        expectRule(
            encodeDoc({
                ...doc,
                fills: [fills[0]!, { fieldIndex: 1, kind: "text", value: "x".repeat(201) }, fills[2]!],
            }),
            "CHARS",
        )
        expectRule(
            encodeDoc({
                ...doc,
                fills: [fills[0]!, { fieldIndex: 1, kind: "text", value: "" }, fills[2]!],
            }),
            "CHARS",
        )
        expectRule(
            encodeDoc({
                ...doc,
                fills: [fills[0]!, { fieldIndex: 1, kind: "text", value: "a b" }, fills[2]!],
            }),
            "CHARS",
        )
    })

    it("rejects stroke points outside the field and bad stroke/point counts", () => {
        const sig = (strokes: Array<Array<readonly [number, number]>>) => ({
            ...doc,
            fills: [{ fieldIndex: 0, kind: "strokes" as const, strokes }, fills[1]!, fills[2]!],
        })
        expect(
            encodeDoc(
                sig([
                    [
                        [0, 0],
                        [1200, 400],
                    ],
                ]),
            ).ok,
        ).toBe(true)
        expectRule(
            encodeDoc(
                sig([
                    [
                        [0, 0],
                        [1201, 400],
                    ],
                ]),
            ),
            "FILL",
        )
        expectRule(
            encodeDoc(
                sig([
                    [
                        [0, 0],
                        [10, 401],
                    ],
                ]),
            ),
            "FILL",
        )
        expectRule(
            encodeDoc(
                sig([
                    [
                        [-1, 0],
                        [10, 10],
                    ],
                ]),
            ),
            "FILL",
        )
        expectRule(encodeDoc(sig([[[5, 5]]])), "FILL")
        expectRule(encodeDoc(sig([])), "FILL")
        expectRule(
            encodeDoc(
                sig(
                    Array.from(
                        { length: 256 },
                        () =>
                            [
                                [1, 1],
                                [2, 2],
                            ] as Array<readonly [number, number]>,
                    ),
                ),
            ),
            "FILL",
        )
        expect(
            encodeDoc(
                sig(
                    Array.from(
                        { length: 255 },
                        () =>
                            [
                                [1, 1],
                                [2, 2],
                            ] as Array<readonly [number, number]>,
                    ),
                ),
            ).ok,
        ).toBe(true)
        expectRule(encodeDoc(sig([Array.from({ length: 2049 }, (_, i) => [i % 1200, 0] as const)])), "FILL")
        expect(encodeDoc(sig([Array.from({ length: 2048 }, (_, i) => [i % 1200, 0] as const)])).ok).toBe(true)
    })

    it("enforces Σ points per field ≤ 16384 and per Fills ≤ 131072", () => {
        const stroke = Array.from({ length: 2048 }, (_, i) => [i % 400, i % 400] as const)
        const eight = Array.from({ length: 8 }, () => stroke)
        const nine = Array.from({ length: 9 }, () => stroke)
        const d = {
            ...doc,
            fills: [{ fieldIndex: 0, kind: "strokes" as const, strokes: eight }, fills[1]!, fills[2]!],
        }
        expect(encodeDoc(d).ok).toBe(true)
        expectRule(
            encodeDoc({
                ...d,
                fills: [{ fieldIndex: 0, kind: "strokes" as const, strokes: nine }, fills[1]!, fills[2]!],
            }),
            "FILL",
        )
        // 9 signature fields × 16384 points = 147456 > 131072
        const fields = Array.from({ length: 9 }, (_, i) => ({
            ...sampleFields[0]!,
            x_q: 100 + i * 10,
            required: false,
        }))
        const many = fields.map((_, i) => ({
            fieldIndex: i,
            kind: "strokes" as const,
            strokes: eight,
        }))
        expect(encodeDoc({ ...doc, fields: fields.slice(0, 8), fills: many.slice(0, 8) }).ok).toBe(true)
        expectRule(encodeDoc({ ...doc, fields, fills: many }), "FILL")
    })

    it("requires every required issuer field to be filled", () => {
        expectRule(encodeDoc({ ...doc, fills: [fills[0]!, fills[1]!] }), "FILL")
        expectRule(encodeDoc({ ...doc, fills: [fills[1]!, fills[2]!] }), "FILL")
        // counterparty required fields are not required in Doc.FILLS
        expect(encodeDoc(doc).ok).toBe(true)
    })

    it("rejects more fills than fields while decoding", () => {
        const body = bytesOf(uv(7))
        expectRule(decodeDoc(replaceSection(valid, TAG_FILLS, body)), "FILL")
    })
})

describe("rule 8 CHARS", () => {
    it("rejects forbidden characters in every str", () => {
        const d = sampleDoc()
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, title: "a\u0000" } }), "CHARS", "title")
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, issuerName: "‮abc" } }), "CHARS", "issuerName")
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, counterpartyName: "x⁦" } }), "CHARS", "counterpartyName")
        expectRule(encodeDoc({ ...d, source: { ...d.source, fileName: "a\nb.pdf" } }), "CHARS", "fileName")
        expectRule(
            encodeDoc({
                ...d,
                fields: d.fields.map((f, i) => (i === 1 ? { ...f, label: "l\u0085" } : f)),
            }),
            "CHARS",
            "label",
        )
        expectRule(
            encodeDoc({ ...d, text: d.text.map((r, i) => (i === 0 ? { ...r, text: "tab\there" } : r)) }),
            "CHARS",
            "text[0]",
        )
    })

    it("enforces character counts (not bytes, not UTF-16 units)", () => {
        const d = sampleDoc()
        expect(encodeDoc({ ...d, meta: { ...d.meta, title: "😀".repeat(200) } }).ok).toBe(true)
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, title: "😀".repeat(201) } }), "CHARS", "title")
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, title: "" } }), "CHARS", "title")
        expect(encodeDoc({ ...d, meta: { ...d.meta, issuerName: "あ".repeat(100) } }).ok).toBe(true)
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, issuerName: "あ".repeat(101) } }), "CHARS")
    })

    it("rejects invalid UTF-8 in a str and in a TEXT run slice", () => {
        const meta = sectionBody(valid, TAG_META)
        const bad = meta.slice()
        bad[1] = 0xff // first title byte
        expectRule(decodeDoc(replaceSection(valid, TAG_META, bad)), "CHARS", "title")
        // Each run slice must be valid UTF-8 on its own: split 'あ' (e3 81 82) across two runs.
        const w = new ByteWriter()
        writeUv(w, 1)
        writeUv(w, 48)
        writeUv(w, 2)
        for (const len of [1, 2]) {
            writeUv(w, 0)
            writeSv(w, 100)
            writeSv(w, 100)
            writeUv(w, 0)
            writeUv(w, 10)
            writeUv(w, 0)
            writeUv(w, len)
        }
        w.bytes(utf8Encode("あ"))
        expectRule(decodeDoc(withText(w.toBytes())), "CHARS", "text[0]")
    })

    it("rejects forbidden characters in a decoded TEXT run", () => {
        const body = textBody([48], [{ dx: 100, dy: 100, si: 0, w: 100, flags: 0, t: "a\u0001" }])
        expectRule(decodeDoc(withText(body)), "CHARS", "text[0]")
    })

    it("rejects unpaired surrogates on encode", () => {
        const d = sampleDoc()
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, title: "x\uDC00" } }), "CHARS")
    })
})

describe("validateDoc misc", () => {
    it("accepts the sample and rejects model-level junk", () => {
        expect(validateDoc(sampleDoc()).ok).toBe(true)
        const d = sampleDoc()
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, createdAt: -1 } }), "RANGE")
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, expiresAt: 1.5 } }), "RANGE")
        expectRule(encodeDoc({ ...d, meta: { ...d.meta, anchor: { txid: new Uint8Array(31), vout: 0 } } }), "RANGE")
        expectRule(
            encodeDoc({ ...d, meta: { ...d.meta, anchor: { txid: new Uint8Array(32), vout: 2 ** 32 } } }),
            "RANGE",
        )
        expectRule(encodeDoc({ ...d, source: { ...d.source, pdfSha256: new Uint8Array(31) } }), "RANGE")
        expectRule(encodeDoc({ ...d, pages: [] }), "RANGE")
        expectRule(encodeDoc({ ...d, fields: [...d.fields, { ...d.fields[0]!, type: 9 as FieldType }] }), "RANGE")
        expectRule(encodeDoc({ ...d, fields: [...d.fields, { ...d.fields[0]!, assignee: 2 as Party }] }), "RANGE")
    })

    it("keeps META.anchor vout little-endian", () => {
        const d = sampleDoc()
        const bytes = enc({
            ...d,
            meta: { ...d.meta, anchor: { txid: new Uint8Array(32).fill(7), vout: 0x01020304 } },
        })
        const meta = sectionBody(bytes, TAG_META)
        expect(Array.from(meta.slice(meta.length - 4))).toEqual([4, 3, 2, 1])
        const back = decodeDoc(bytes)
        expect(back.ok && back.value.meta.anchor.vout).toBe(0x01020304)
        expect(counterpartyPub.length).toBe(33)
    })

    it("decodes a Doc with 200000 runs quickly", () => {
        const runs: TextRun[] = Array.from({ length: 200_000 }, (_, i) => ({
            page: 1,
            x_q: 100 + (i % 50),
            y_q: 100 + (i % 7000),
            size_qq: 16 + (i % 100),
            width_q: 100,
            orientation: { kind: "quarter", k: 0 } as const,
            boldGuess: false,
            text: i % 2 === 0 ? "ab" : "字",
        }))
        const bytes = enc(minimalDoc({ text: runs }))
        const t0 = performance.now()
        const d = decodeDoc(bytes)
        const ms = performance.now() - t0
        expect(d.ok).toBe(true)
        expect(ms).toBeLessThan(5000)
        const over = enc(minimalDoc({ text: runs.slice(0, 1) }))
        expect(over.length).toBeGreaterThan(0)
        expectRule(encodeDoc(minimalDoc({ text: [...runs, runs[0]!] })), "RANGE", "text")
    })
})
