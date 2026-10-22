import { FIELD_MIN_WH_Q, FieldType, fieldRectFromPercent, fieldRectToPercent } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { clampPercentRect, fieldRectIfValid, keyboardRect, minPercentForPage, newFieldRect } from "../field-geometry.js"

const A4 = { w_q: 5953, h_q: 8419 }

describe("field geometry (SPEC §3.8)", () => {
    it("minimum sizes survive the §3.8 rounding (w/h ≥ 40 q) anywhere on the page", () => {
        const { minWPct, minHPct } = minPercentForPage(A4)
        for (let i = 0; i < 500; i++) {
            const xPct = (i * 7.31) % (100 - minWPct)
            const yPct = (i * 3.17) % (100 - minHPct)
            const q = fieldRectFromPercent(A4, { xPct, yPct, widthPct: minWPct, heightPct: minHPct })
            expect(q.w_q).toBeGreaterThanOrEqual(FIELD_MIN_WH_Q)
            expect(q.h_q).toBeGreaterThanOrEqual(FIELD_MIN_WH_Q)
        }
    })

    it("clamps rectangles into the page", () => {
        const r = clampPercentRect({ xPct: 95, yPct: -5, widthPct: 20, heightPct: 0.1 }, A4)
        expect(r.xPct + r.widthPct).toBeLessThanOrEqual(100)
        expect(r.yPct).toBe(0)
        expect(fieldRectIfValid(A4, r)).not.toBeNull()
    })

    it("validates the stored rectangle", () => {
        expect(fieldRectIfValid(A4, { xPct: 10, yPct: 10, widthPct: 30, heightPct: 5 })).toEqual(
            fieldRectFromPercent(A4, { xPct: 10, yPct: 10, widthPct: 30, heightPct: 5 }),
        )
        expect(fieldRectIfValid(A4, { xPct: 10, yPct: 10, widthPct: 0.1, heightPct: 5 })).toBeNull()
        expect(fieldRectIfValid(A4, { xPct: 90, yPct: 10, widthPct: 20, heightPct: 5 })).toBeNull()
    })

    it("places new fields centred on the click and inside the page", () => {
        for (const type of [FieldType.Signature, FieldType.Text, FieldType.Date, FieldType.Stamp]) {
            const r = newFieldRect(A4, type, 99, 1)
            const q = fieldRectIfValid(A4, r)
            expect(q).not.toBeNull()
            const back = fieldRectToPercent(A4, q as NonNullable<typeof q>)
            expect(back.xPct).toBeCloseTo(r.xPct, 1)
        }
        const centred = newFieldRect(A4, FieldType.Signature, 50, 50)
        expect(centred.xPct + centred.widthPct / 2).toBeCloseTo(50, 5)
        expect(centred.yPct + centred.heightPct / 2).toBeCloseTo(50, 5)
    })
})

describe("keyboard placement (accessibility)", () => {
    const r = { xPct: 10, yPct: 20, widthPct: 30, heightPct: 5 }
    const { minWPct, minHPct } = minPercentForPage(A4)

    it("moves by 0.5 % (5 % with Shift) and ignores other keys", () => {
        expect(keyboardRect(r, "ArrowRight", false, false, minWPct, minHPct)).toEqual({ ...r, xPct: 10.5 })
        expect(keyboardRect(r, "ArrowUp", true, false, minWPct, minHPct)).toEqual({ ...r, yPct: 15 })
        expect(keyboardRect(r, "Enter", false, false, minWPct, minHPct)).toBeNull()
    })

    it("never leaves the page", () => {
        expect(keyboardRect({ ...r, xPct: 0.2 }, "ArrowLeft", false, false, minWPct, minHPct)?.xPct).toBe(0)
        expect(keyboardRect({ ...r, xPct: 69 }, "ArrowRight", true, false, minWPct, minHPct)?.xPct).toBe(70)
        expect(keyboardRect({ ...r, yPct: 94 }, "ArrowDown", true, false, minWPct, minHPct)?.yPct).toBe(95)
    })

    it("resizes with Alt, keeping the §3.8 minimum and the page edge", () => {
        expect(keyboardRect(r, "ArrowRight", true, true, minWPct, minHPct)).toEqual({ ...r, widthPct: 35 })
        const small = keyboardRect({ ...r, heightPct: minHPct }, "ArrowUp", true, true, minWPct, minHPct)
        expect(small?.heightPct).toBe(minHPct)
        const wide = keyboardRect({ ...r, xPct: 60, widthPct: 38 }, "ArrowRight", true, true, minWPct, minHPct)
        expect(wide?.widthPct).toBe(40)
        const q = fieldRectIfValid(A4, small as NonNullable<typeof small>)
        expect(q).not.toBeNull()
    })
})
