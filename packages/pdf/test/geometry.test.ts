import { GraphicKind, type Page } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import {
    graphicIsValid,
    mul,
    normDeg,
    orientationFromAngle,
    orientationKey,
    runFitsPage,
    toMatrix,
} from "../src/geometry"

const PAGE: Page = { w_q: 1000, h_q: 2000 }

describe("matrices", () => {
    it("multiplies like pdfjs Util.transform", () => {
        const a = [2, 0, 0, 3, 10, 20] as const
        const b = [1, 0, 0, 1, 5, 7] as const
        expect(mul(a, b)).toEqual([2, 0, 0, 3, 20, 41])
        expect(toMatrix(new Float32Array([1, 2, 3, 4, 5, 6]))).toEqual([1, 2, 3, 4, 5, 6])
        expect(toMatrix([1, 2, 3])).toBeNull()
        expect(toMatrix([1, 2, 3, 4, 5, Number.NaN])).toBeNull()
        expect(toMatrix(null)).toBeNull()
    })

    it("normalises angles", () => {
        expect(normDeg(-90)).toBe(270)
        expect(normDeg(360)).toBe(0)
        expect(normDeg(725)).toBe(5)
        expect(Object.is(normDeg(-0), 0)).toBe(true)
        expect(Object.is((orientationFromAngle(-0) as { k: number }).k, 0)).toBe(true)
        expect(orientationFromAngle(-0.2)).toEqual({ kind: "quarter", k: 0 })
    })
})

describe("rotation snapping (SPEC §9.1)", () => {
    it("snaps within 0.5° of a quarter turn", () => {
        expect(orientationFromAngle(0.4)).toEqual({ kind: "quarter", k: 0 })
        expect(orientationFromAngle(359.6)).toEqual({ kind: "quarter", k: 0 })
        expect(orientationFromAngle(89.5)).toEqual({ kind: "quarter", k: 1 })
        expect(orientationFromAngle(180.5)).toEqual({ kind: "quarter", k: 2 })
        expect(orientationFromAngle(270)).toEqual({ kind: "quarter", k: 3 })
    })

    it("uses bit3 / angle_dd otherwise", () => {
        expect(orientationFromAngle(45)).toEqual({ kind: "angle", angle_dd: 450 })
        expect(orientationFromAngle(89.4)).toEqual({ kind: "angle", angle_dd: 894 })
        expect(orientationFromAngle(359.44)).toEqual({ kind: "angle", angle_dd: 3594 })
        expect(orientationKey({ kind: "angle", angle_dd: 450 })).not.toBe(
            orientationKey({ kind: "angle", angle_dd: 451 }),
        )
        expect(orientationKey({ kind: "vertical" })).toBe("v")
    })
})

describe("TEXT box visibility (SPEC §3.13-4)", () => {
    const run = (o: Partial<Parameters<typeof runFitsPage>[0]>) => ({
        x_q: 100,
        y_q: 100,
        size_qq: 40, // 10pt → sz = 100q
        width_q: 500,
        orientation: { kind: "quarter", k: 0 } as const,
        ...o,
    })

    it("checks the four corners of horizontal runs exactly", () => {
        expect(runFitsPage(run({}), PAGE)).toBe(true)
        expect(runFitsPage(run({ x_q: 500 }), PAGE)).toBe(true) // right edge 1000 = W
        expect(runFitsPage(run({ x_q: 501 }), PAGE)).toBe(false)
        expect(runFitsPage(run({ y_q: 1900 }), PAGE)).toBe(true) // top 2000 = H
        expect(runFitsPage(run({ y_q: 1901 }), PAGE)).toBe(false)
        expect(runFitsPage(run({ y_q: -1 }), PAGE)).toBe(false)
    })

    it("uses half-q precision of sz (size_qq·5/2)", () => {
        // size_qq 41 → sz = 102.5q: y = 1897 → top 1999.5 fits, y = 1898 → 2000.5 does not.
        expect(runFitsPage(run({ size_qq: 41, y_q: 1897 }), PAGE)).toBe(true)
        expect(runFitsPage(run({ size_qq: 41, y_q: 1898 }), PAGE)).toBe(false)
    })

    it("rotates the box for k = 1..3", () => {
        // k = 1: u = up, v = left → needs x ≥ sz.
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 1 }, x_q: 100, y_q: 100 }), PAGE)).toBe(true)
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 1 }, x_q: 99, y_q: 100 }), PAGE)).toBe(false)
        // k = 2: u = left, v = down.
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 2 }, x_q: 500, y_q: 100 }), PAGE)).toBe(true)
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 2 }, x_q: 499, y_q: 100 }), PAGE)).toBe(false)
        // k = 3: u = down, v = right.
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 3 }, x_q: 900, y_q: 500 }), PAGE)).toBe(true)
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 3 }, x_q: 901, y_q: 500 }), PAGE)).toBe(false)
        expect(runFitsPage(run({ orientation: { kind: "quarter", k: 3 }, x_q: 900, y_q: 499 }), PAGE)).toBe(false)
    })

    it("treats vertical runs as u = down, v = right", () => {
        expect(runFitsPage(run({ orientation: { kind: "vertical" }, x_q: 900, y_q: 1999 }), PAGE)).toBe(true)
        expect(runFitsPage(run({ orientation: { kind: "vertical" }, x_q: 901, y_q: 1999 }), PAGE)).toBe(false)
        expect(runFitsPage(run({ orientation: { kind: "vertical" }, x_q: 0, y_q: 499 }), PAGE)).toBe(false)
    })

    it("allows ±1q for arbitrary angles in the decoder and 0 in the extractor", () => {
        // 90.0° expressed as an arbitrary angle: corner x = 100 − 100·cos(0)… → exactly 0 after trig noise.
        const r = run({ orientation: { kind: "angle", angle_dd: 900 }, x_q: 100, y_q: 100 })
        expect(runFitsPage(r, PAGE)).toBe(true)
        const slightlyOut = run({ orientation: { kind: "angle", angle_dd: 900 }, x_q: 99, y_q: 100 })
        expect(runFitsPage(slightlyOut, PAGE, 1)).toBe(true)
        expect(runFitsPage(slightlyOut, PAGE, 0)).toBe(false)
        expect(runFitsPage(run({ orientation: { kind: "angle", angle_dd: 450 }, x_q: 100, y_q: 100 }), PAGE, 0)).toBe(
            true,
        )
    })
})

describe("GRAPHICS validity (SPEC §3.7 / §3.13-5)", () => {
    it("requires endpoints inside the page and shape rules", () => {
        const line = {
            page: 1,
            kind: GraphicKind.Line,
            x1_q: 0,
            y1_q: 0,
            x2_q: 1000,
            y2_q: 2000,
            strokeW_q: 10,
        } as const
        expect(graphicIsValid(line, PAGE)).toBe(true)
        expect(graphicIsValid({ ...line, x2_q: 1001 }, PAGE)).toBe(false)
        expect(graphicIsValid({ ...line, x2_q: 0, y2_q: 0 }, PAGE)).toBe(false)
        expect(graphicIsValid({ ...line, strokeW_q: 51 }, PAGE)).toBe(false)
        const rect = {
            page: 1,
            kind: GraphicKind.StrokedRect,
            x1_q: 10,
            y1_q: 10,
            x2_q: 11,
            y2_q: 11,
            strokeW_q: 1,
        } as const
        expect(graphicIsValid(rect, PAGE)).toBe(true)
        expect(graphicIsValid({ ...rect, x2_q: 10 }, PAGE)).toBe(false)
        const fill = {
            page: 1,
            kind: GraphicKind.FilledRect,
            x1_q: 10,
            y1_q: 10,
            x2_q: 20,
            y2_q: 20,
            gray: 255,
        } as const
        expect(graphicIsValid(fill, PAGE)).toBe(true)
        expect(graphicIsValid({ ...fill, gray: 256 }, PAGE)).toBe(false)
    })
})
