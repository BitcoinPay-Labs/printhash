import type { TextRun } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import type { FontMetrics } from "../src/font"
import { computeQuality, QUALITY_MESSAGES, type QualityInput } from "../src/quality"

/** Pretends U+0E00–0E7F (Thai) and U+1F600 are missing from the font. */
const metrics: FontMetrics = {
    hasGlyphForCodePoint: (cp) => !((cp >= 0x0e00 && cp <= 0x0e7f) || cp === 0x1f600),
    widthOfTextAtSize: () => 0,
}

const run = (page: number, text: string): TextRun => ({
    page,
    x_q: 0,
    y_q: 0,
    size_qq: 40,
    width_q: 0,
    orientation: { kind: "quarter", k: 0 },
    boldGuess: false,
    text,
})

const input = (o: Partial<QualityInput>): QualityInput => ({
    pageCount: 2,
    runs: [],
    imagePages: [],
    unconverted: [],
    dropped: [],
    isPureXfa: false,
    graphicsOmitted: null,
    snappedRuns: 0,
    metrics,
    ...o,
})

describe("computeQuality (SPEC §9.1)", () => {
    it("E1 when there are no characters (whitespace does not count)", () => {
        const q = computeQuality(input({ runs: [run(1, " 　 ")] }))
        expect(q.ok).toBe(false)
        expect(q.errors).toEqual([{ code: "E1" }])
        expect(q.charCount).toBe(0)
        expect(q.warnings).toContainEqual({ code: "W1", pages: [1, 2] })
    })

    it("E2 when undrawable characters reach 50 %", () => {
        const half = computeQuality(input({ runs: [run(1, "あいกข")] }))
        expect(half.errors).toEqual([{ code: "E2", undrawable: 2, chars: 4 }])
        const below = computeQuality(input({ runs: [run(1, "あいうก"), run(2, "え")] }))
        expect(below.errors).toEqual([])
        expect(below.ok).toBe(true)
    })

    it("W3 lists pages, U+XXXX code points and counts", () => {
        const q = computeQuality(
            input({ pageCount: 3, runs: [run(1, "あกก"), run(1, "いう"), run(3, "え😀ก"), run(3, "おかきくけこ")] }),
        )
        const w3 = q.warnings.find((w) => w.code === "W3")
        expect(w3).toEqual({
            code: "W3",
            pages: [1, 3],
            total: 4,
            codePoints: ["U+0E01", "U+1F600"],
            byPage: [
                { page: 1, codePoints: [{ codePoint: "U+0E01", count: 2 }] },
                {
                    page: 3,
                    codePoints: [
                        { codePoint: "U+0E01", count: 1 },
                        { codePoint: "U+1F600", count: 1 },
                    ],
                },
            ],
        })
        expect(q.warnings).toContainEqual({ code: "W1", pages: [2] })
    })

    it("reports W2, W4, dropped items, graphics limit and size snapping", () => {
        const q = computeQuality(
            input({
                runs: [run(1, "あ"), run(2, "い")],
                imagePages: [2, 1, 2],
                unconverted: [{ page: 2, subtype: "FreeText" }],
                dropped: [{ kind: "text", page: 1, reason: "outOfPage", text: "x" }],
                graphicsOmitted: 20001,
                snappedRuns: 3,
            }),
        )
        expect(q.warnings).toEqual([
            { code: "W2", pages: [1, 2] },
            { code: "W4", pages: [2], annotations: [{ page: 2, subtype: "FreeText" }] },
            { code: "DROPPED", pages: [1], items: [{ kind: "text", page: 1, reason: "outOfPage", text: "x" }] },
            { code: "GRAPHICS_LIMIT", count: 20001 },
            { code: "SIZES_SNAPPED", runs: 3 },
        ])
    })

    it("rejects pure XFA", () => {
        expect(computeQuality(input({ isPureXfa: true, runs: [run(1, "あ")] })).errors).toEqual([{ code: "XFA" }])
    })

    it("has ja/en messages for every code", () => {
        for (const code of [
            "E1",
            "E2",
            "XFA",
            "W1",
            "W2",
            "W3",
            "W4",
            "DROPPED",
            "GRAPHICS_LIMIT",
            "SIZES_SNAPPED",
        ] as const) {
            expect(QUALITY_MESSAGES[code].ja.length).toBeGreaterThan(0)
            expect(QUALITY_MESSAGES[code].en.length).toBeGreaterThan(0)
        }
        expect(QUALITY_MESSAGES.E1.ja).toBe(
            "この PDF には文字情報がありません（スキャン画像またはアウトライン化された文字）",
        )
        expect(QUALITY_MESSAGES.E2.ja).toBe("文字コード情報が欠けているため変換できません")
        expect(QUALITY_MESSAGES.W2.ja).toBe("画像・ロゴ・印影は収録されず、署名対象になりません")
    })
})
