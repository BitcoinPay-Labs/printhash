import {
    FIELD_POINTS_MAX,
    type Field,
    FieldType,
    Party,
    STROKE_POINTS_MAX,
    STROKES_MAX,
    type Stroke,
    validateFills,
} from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import {
    countPoints,
    cssToFieldQ,
    fieldQToCss,
    keyboardPenStep,
    type Point,
    padGeometry,
    RDP_EPSILON_Q,
    StrokeRecorder,
    simplifyStroke,
    strokesFill,
    validateStrokes,
} from "../strokes.js"

const W = 1500
const H = 600

const FIELD: Field = {
    type: FieldType.Signature,
    assignee: Party.Counterparty,
    page: 1,
    x_q: 100,
    y_q: 100,
    w_q: W,
    h_q: H,
    fontSize_qq: 0,
    required: true,
    label: "sig",
}

describe("padGeometry (SPEC §8.4: same aspect ratio as the field, letterboxed)", () => {
    it("fills the width when the height allows", () => {
        const g = padGeometry(500, 400, W, H)
        expect(g.padW).toBe(500)
        expect(g.padH).toBe(200)
        expect(g.offsetX).toBe(0)
        expect(g.scale).toBe(3)
    })

    it("letterboxes when the height is the limit", () => {
        const g = padGeometry(1000, 200, 600, 600)
        expect(g.padW).toBe(200)
        expect(g.padH).toBe(200)
        expect(g.offsetX).toBe(400)
        expect(g.padW / g.padH).toBeCloseTo(1)
    })

    it("degrades safely on zero sizes", () => {
        expect(padGeometry(0, 200, W, H).padW).toBe(0)
    })
})

describe("cssToFieldQ (x_q = round(x·s), y_q = round((padH − y)·s), clamped)", () => {
    it("maps with one scale and flips y", () => {
        // 1500×600 の欄に 500×200 のパッド。倍率は 3
        expect(cssToFieldQ(0, 200, 500, 200, W, H)).toEqual([0, 0])
        expect(cssToFieldQ(500, 0, 500, 200, W, H)).toEqual([W, H])
        expect(cssToFieldQ(10.4, 100.2, 500, 200, W, H)).toEqual([31, 299])
    })

    it("clamps into the field", () => {
        expect(cssToFieldQ(-20, 260, 500, 200, W, H)).toEqual([0, 0])
        expect(cssToFieldQ(900, -50, 500, 200, W, H)).toEqual([W, H])
    })

    it("is inverted by fieldQToCss", () => {
        const [x, y] = fieldQToCss(31, 299, 500, 200, W)
        expect(cssToFieldQ(x, y, 500, 200, W, H)).toEqual([31, 299])
    })
})

describe("simplifyStroke (RDP, ε ≤ 2.5 q)", () => {
    it("keeps end points and removes collinear points", () => {
        const line: Point[] = Array.from({ length: 50 }, (_, i) => [i * 10, i * 5])
        expect(simplifyStroke(line)).toEqual([
            [0, 0],
            [490, 245],
        ])
    })

    it("keeps corners beyond ε", () => {
        const v: Point[] = [
            [0, 0],
            [50, 1],
            [100, 0],
            [100, 100],
        ]
        expect(simplifyStroke(v)).toEqual([
            [0, 0],
            [100, 0],
            [100, 100],
        ])
        expect(RDP_EPSILON_Q).toBeLessThanOrEqual(2.5)
    })

    it("returns taps and two-point strokes unchanged", () => {
        expect(
            simplifyStroke([
                [5, 5],
                [5, 5],
            ]),
        ).toEqual([
            [5, 5],
            [5, 5],
        ])
    })
})

describe("StrokeRecorder (SPEC §8.4 input rules)", () => {
    it("records a tap as the same point twice", () => {
        const r = new StrokeRecorder(W, H)
        r.begin([10, 10])
        expect(r.end()).toEqual([
            [
                [10, 10],
                [10, 10],
            ],
        ])
    })

    it("skips consecutive duplicate points and clamps", () => {
        const r = new StrokeRecorder(W, H, [], 0)
        r.begin([10, 10])
        r.extend([10, 10])
        r.extend([20, 30])
        r.extend([20, 30])
        r.extend([W + 50, -5])
        expect(r.end()).toEqual([
            [
                [10, 10],
                [20, 30],
                [W, 0],
            ],
        ])
    })

    it("splits a stroke at 2048 points, continuing from the last point", () => {
        const r = new StrokeRecorder(W, H, [], 0)
        r.begin([0, 0])
        for (let i = 1; i < STROKE_POINTS_MAX + 10; i++) r.extend([i % W, i % 2 === 0 ? 0 : 1])
        const strokes = r.end()
        expect(strokes).toHaveLength(2)
        expect(strokes[0]).toHaveLength(STROKE_POINTS_MAX)
        const last = (strokes[0] as Stroke)[STROKE_POINTS_MAX - 1]
        expect((strokes[1] as Stroke)[0]).toEqual(last)
        expect(validateStrokes(strokes, W, H)).toBeNull()
    })

    it("stops at 255 strokes", () => {
        const r = new StrokeRecorder(W, H)
        for (let i = 0; i < STROKES_MAX; i++) {
            expect(r.begin([i, i])).toBe("ok")
            r.end()
        }
        expect(r.begin([1, 1])).toBe("limit")
        expect(r.limitReached).toBe(true)
        expect(r.strokes()).toHaveLength(STROKES_MAX)
        expect(validateStrokes(r.strokes(), W, H)).toBeNull()
        r.undo()
        expect(r.limitReached).toBe(false)
        expect(r.begin([2, 2])).toBe("ok")
    })

    it("stops at 16384 points per field", () => {
        const r = new StrokeRecorder(W, H, [], 0)
        let hit = false
        for (let s = 0; s < 20 && !hit; s++) {
            if (r.begin([0, s]) === "limit") {
                hit = true
                break
            }
            for (let i = 1; i < 1000; i++) {
                if (r.extend([i % W, (s + (i % 2)) % H]) === "limit") {
                    hit = true
                    break
                }
            }
            r.end()
        }
        expect(hit).toBe(true)
        expect(r.limitReached).toBe(true)
        const strokes = r.strokes()
        expect(countPoints(strokes)).toBeLessThanOrEqual(FIELD_POINTS_MAX)
        expect(validateStrokes(strokes, W, H)).toBeNull()
        r.clear()
        expect(r.strokes()).toEqual([])
        expect(r.limitReached).toBe(false)
    })

    it("produces fills the @printhash/bsc validator accepts", () => {
        const r = new StrokeRecorder(W, H)
        r.begin([0, 0])
        for (let i = 1; i <= 100; i++) r.extend([i * 7, Math.round(300 + 200 * Math.sin(i / 8))])
        r.end()
        r.begin([700, 300])
        r.end()
        const fill = strokesFill(0, r.strokes())
        expect(validateFills([fill], [FIELD], Party.Counterparty, true).ok).toBe(true)
    })
})

describe("validateStrokes (SPEC §3.9)", () => {
    it("rejects empty, out-of-field and malformed input", () => {
        expect(validateStrokes([], W, H)).not.toBeNull()
        expect(validateStrokes([[[0, 0]]], W, H)).not.toBeNull()
        expect(
            validateStrokes(
                [
                    [
                        [0, 0],
                        [W + 1, 0],
                    ],
                ],
                W,
                H,
            ),
        ).not.toBeNull()
        expect(
            validateStrokes(
                [
                    [
                        [0, 0],
                        [1.5, 0],
                    ],
                ],
                W,
                H,
            ),
        ).not.toBeNull()
    })
})

describe("keyboardPenStep (keyboard signing)", () => {
    it("moves by a fraction of the field, +y up, clamped into the field", () => {
        expect(keyboardPenStep([100, 100], "ArrowRight", false, 1800, 480)).toEqual([175, 100])
        expect(keyboardPenStep([100, 100], "ArrowUp", false, 1800, 480)).toEqual([100, 140])
        expect(keyboardPenStep([100, 100], "ArrowDown", true, 1800, 480)).toEqual([100, 0])
        expect(keyboardPenStep([1790, 470], "ArrowRight", true, 1800, 480)).toEqual([1800, 470])
        expect(keyboardPenStep([0, 0], "a", false, 1800, 480)).toBeNull()
    })

    it("keyboard strokes recorded through StrokeRecorder validate against §3.9", () => {
        const rec = new StrokeRecorder(1800, 480)
        let p: Point = [180, 240]
        expect(rec.begin(p)).toBe("ok")
        for (const k of ["ArrowRight", "ArrowUp", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowRight"]) {
            p = keyboardPenStep(p, k, false, 1800, 480) as Point
            rec.extend(p)
        }
        rec.end()
        const strokes = rec.strokes()
        expect(strokes).toHaveLength(1)
        expect(validateStrokes(strokes, 1800, 480)).toBeNull()
    })
})
