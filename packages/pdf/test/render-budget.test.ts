import { TEXT_RUNS_MAX, type TextRun, validateDoc } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { AUTO_RENDER_BUDGET, exceedsRenderBudget, renderComplexity } from "../src/render-budget"
import { maxRunsText, sampleDoc, sampleInput } from "./sample-input"

describe("renderComplexity / exceedsRenderBudget (PDF-1)", () => {
    it("keeps ordinary contracts inside the automatic-render budget", () => {
        const c = renderComplexity(sampleInput("EXECUTED"))
        expect(c).toEqual({
            pages: 2,
            runs: 7,
            // 6 horizontal / angled runs + one draw per glyph of the 3-glyph vertical run
            textDraws: 6 + 3,
            // TEXT code points + the two text fills ('株式会社テスト 代表 佐藤' and '2026-10-11')
            codePoints: 7 + 7 + 16 + 5 + 5 + 3 + 5 + 13 + 10,
            graphics: 3,
            // issuer signature 4 + 2 points, counterparty signature 2, stamp 3
            strokePoints: 6 + 2 + 3,
        })
        expect(exceedsRenderBudget(c)).toBe(false)
    })

    it("flags a spec-valid Doc with TEXT_RUNS_MAX runs as too complex for an automatic render", () => {
        const doc = sampleDoc({ text: maxRunsText() })
        expect(validateDoc(doc).ok).toBe(true)
        const c = renderComplexity(sampleInput("PENDING", { doc }))
        expect(c.runs).toBe(TEXT_RUNS_MAX)
        expect(c.textDraws).toBe(TEXT_RUNS_MAX)
        expect(exceedsRenderBudget(c)).toBe(true)
    })

    it("counts every glyph of a vertical run as a separate draw", () => {
        const vertical: TextRun = {
            page: 1,
            x_q: 3000,
            y_q: 8000,
            size_qq: 16,
            width_q: 4000,
            orientation: { kind: "vertical" },
            boldGuess: false,
            text: "縦".repeat(1000),
        }
        const runs = Array.from({ length: 61 }, () => vertical)
        const c = renderComplexity(sampleInput("PENDING", { doc: sampleDoc({ text: runs }) }))
        expect(c.runs).toBe(61)
        expect(c.textDraws).toBe(61_000)
        expect(exceedsRenderBudget(c)).toBe(true)
    })

    it("applies a caller-supplied budget to every figure", () => {
        const c = renderComplexity(sampleInput("EXECUTED"))
        expect(exceedsRenderBudget(c, { ...AUTO_RENDER_BUDGET, graphics: 2 })).toBe(true)
        expect(exceedsRenderBudget(c, { ...AUTO_RENDER_BUDGET, strokePoints: 10 })).toBe(true)
        expect(exceedsRenderBudget(c, { ...AUTO_RENDER_BUDGET, codePoints: 70 })).toBe(true)
        expect(exceedsRenderBudget(c, { ...AUTO_RENDER_BUDGET, textDraws: 8 })).toBe(true)
        expect(exceedsRenderBudget(c, { textDraws: 9, codePoints: 71, graphics: 3, strokePoints: 11 })).toBe(false)
    })
})
