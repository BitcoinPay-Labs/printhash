import { type Graphic, GraphicKind, type TextRun } from "@printhash/bsc"
import { beforeAll, describe, expect, it } from "vitest"

import type { Matrix } from "../src/geometry"
import {
    DrawOPS,
    extractPageGraphics,
    type GraphicsContext,
    hasOverlappingRects,
    type OpsTable,
    runInkBox,
    splitDarkFillsUnderText,
} from "../src/graphics"
import { loadPdfjs } from "../src/pdfjs"

let OPS: OpsTable
beforeAll(async () => {
    OPS = (await loadPdfjs()).OPS as unknown as OpsTable
})

const H = 800
const VP: Matrix = [1, 0, 0, -1, 0, H]
const { moveTo: M, lineTo: L, curveTo: C, closePath: Z } = DrawOPS

class OpList {
    fnArray: number[] = []
    argsArray: unknown[] = []
    op(fn: number, args: unknown = null): this {
        this.fnArray.push(fn)
        this.argsArray.push(args)
        return this
    }
    path(paint: number, ...buf: number[]): this {
        return this.pathBuf(paint, buf)
    }
    pathBuf(paint: number, buf: ArrayLike<number>): this {
        return this.op(OPS.constructPath, [paint, [Float32Array.from(buf)], new Float32Array([0, 0, 0, 0])])
    }
    run(vp: Matrix = VP, pageHeight = H, extra: Partial<GraphicsContext> = {}) {
        return extractPageGraphics(this.fnArray, this.argsArray, OPS, {
            page: 1,
            vpTransform: vp,
            pageHeight,
            ...extra,
        })
    }
}

/** A rectangle path in user space. */
const rect = (x: number, y: number, w: number, h: number) => [M, x, y, L, x + w, y, L, x + w, y + h, L, x, y + h, Z]

describe("extractPageGraphics", () => {
    it("converts stroked lines with CTM and viewport, scaling the line width", () => {
        const g = new OpList()
            .op(OPS.save)
            .op(OPS.transform, [2, 0, 0, 2, 10, 10])
            .op(OPS.setLineWidth, [1.5])
            .path(OPS.stroke, M, 0, 0, L, 10, 0)
            .op(OPS.restore)
            .path(OPS.stroke, M, 0, 0, L, 0, 10)
            .run()
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.Line, x1_q: 100, y1_q: 100, x2_q: 300, y2_q: 100, strokeW_q: 30 },
            { page: 1, kind: GraphicKind.Line, x1_q: 0, y1_q: 0, x2_q: 0, y2_q: 100, strokeW_q: 10 },
        ])
        expect(g.hasImages).toBe(false)
    })

    it("turns closed axis-aligned loops into rectangles (kinds 2 and 3)", () => {
        const g = new OpList()
            .op(OPS.setLineWidth, [2])
            .path(OPS.stroke, ...rect(72, 400, 200, 100))
            .op(OPS.setFillRGBColor, ["#808080"])
            .path(OPS.fill, ...rect(300, 400, 100, 50))
            .run()
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.StrokedRect, x1_q: 720, y1_q: 4000, x2_q: 2720, y2_q: 5000, strokeW_q: 20 },
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 3000, y1_q: 4000, x2_q: 4000, y2_q: 4500, gray: 128 },
        ])
    })

    it("accepts a rectangle closed by returning to its start point and fill+stroke paths", () => {
        const g = new OpList()
            .path(OPS.stroke, M, 10, 10, L, 20, 10, L, 20, 20, L, 10, 20, L, 10, 10)
            .op(OPS.setFillRGBColor, ["#000000"])
            .path(OPS.fillStroke, ...rect(50, 50, 10, 10))
            .run()
        expect(g.graphics.map((x) => x.kind)).toEqual([
            GraphicKind.StrokedRect,
            GraphicKind.FilledRect,
            GraphicKind.StrokedRect,
        ])
    })

    it("splits open polylines and non-rectangular closed strokes into lines", () => {
        const g = new OpList().path(OPS.closeStroke, M, 0, 0, L, 10, 0, L, 0, 10, Z).run()
        expect(g.graphics).toHaveLength(3)
        expect(g.graphics.every((x) => x.kind === GraphicKind.Line)).toBe(true)
    })

    it("drops paths with curves, non-rectangular fills and overlapping fill subpaths", () => {
        const g = new OpList()
            .path(OPS.stroke, M, 0, 0, C, 1, 1, 2, 2, 3, 3, L, 10, 10)
            .path(OPS.fill, M, 0, 0, L, 10, 0, L, 5, 8, Z)
            .path(OPS.eoFill, ...rect(0, 0, 100, 100), ...rect(10, 10, 20, 20))
            .run()
        expect(g.graphics).toEqual([])
    })

    it("keeps disjoint multi-rectangle fills", () => {
        const g = new OpList().path(OPS.fill, ...rect(0, 0, 10, 10), ...rect(20, 0, 10, 10)).run()
        expect(g.graphics).toHaveLength(2)
    })

    it("drops near-white, transparent and pattern paint; composites alpha", () => {
        const g = new OpList()
            .op(OPS.setFillRGBColor, ["#f6f6f6"]) // luminance 0.965 ≥ 0.96
            .path(OPS.fill, ...rect(0, 0, 10, 10))
            .op(OPS.setFillRGBColor, ["#f4f4f4"]) // 0.957 < 0.96
            .path(OPS.fill, ...rect(20, 0, 10, 10))
            .op(OPS.setFillTransparent, [])
            .path(OPS.fill, ...rect(40, 0, 10, 10))
            .op(OPS.setFillColorN, ["TilingPattern"])
            .path(OPS.fill, ...rect(60, 0, 10, 10))
            .op(OPS.setFillRGBColor, ["#000000"])
            .op(OPS.setGState, [[["ca", 0.5]]])
            .path(OPS.fill, ...rect(80, 0, 10, 10))
            .op(OPS.setGState, [[["ca", 0]]])
            .path(OPS.fill, ...rect(100, 0, 10, 10))
            .op(OPS.setStrokeRGBColor, ["#ffffff"])
            .path(OPS.stroke, M, 0, 50, L, 100, 50)
            .op(OPS.setStrokeRGBColor, ["#000000"])
            .op(OPS.setGState, [
                [
                    ["CA", 0],
                    ["LW", 3],
                ],
            ])
            .path(OPS.stroke, M, 0, 60, L, 100, 60)
            .run()
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 200, y1_q: 0, x2_q: 300, y2_q: 100, gray: 244 },
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 800, y1_q: 0, x2_q: 900, y2_q: 100, gray: 128 },
        ])
    })

    it("tracks form XObject matrices and restores state afterwards", () => {
        const g = new OpList()
            .op(OPS.paintFormXObjectBegin, [new Float32Array([1, 0, 0, 1, 100, 0]), null])
            .op(OPS.setLineWidth, [4])
            .path(OPS.stroke, M, 0, 0, L, 10, 0)
            .op(OPS.paintFormXObjectEnd, [])
            .path(OPS.stroke, M, 0, 0, L, 10, 0)
            .run()
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.Line, x1_q: 1000, y1_q: 0, x2_q: 1100, y2_q: 0, strokeW_q: 40 },
            { page: 1, kind: GraphicKind.Line, x1_q: 0, y1_q: 0, x2_q: 100, y2_q: 0, strokeW_q: 10 },
        ])
    })

    it("clamps stroke widths to 1..50 q", () => {
        const g = new OpList()
            .op(OPS.setLineWidth, [0])
            .path(OPS.stroke, M, 0, 0, L, 10, 0)
            .op(OPS.setLineWidth, [12])
            .path(OPS.stroke, M, 0, 10, L, 10, 10)
            .run()
        expect(g.graphics.map((x) => (x.kind === GraphicKind.FilledRect ? -1 : x.strokeW_q))).toEqual([1, 50])
    })

    it("applies a rotated viewport (/Rotate 90)", () => {
        // 600×400 page with /Rotate 90 → display 400×600, vp = [0, 1, 1, 0, 0, 0].
        const g = new OpList().path(OPS.stroke, M, 50, 50, L, 150, 50).run([0, 1, 1, 0, 0, 0], 600)
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.Line, x1_q: 500, y1_q: 5500, x2_q: 500, y2_q: 4500, strokeW_q: 10 },
        ])
    })

    it("detects image painting operators (W2)", () => {
        for (const fn of [
            "paintImageXObject",
            "paintInlineImageXObject",
            "paintImageMaskXObject",
            "paintSolidColorImageMask",
        ] as const) {
            expect(new OpList().op(OPS[fn], []).run().hasImages, fn).toBe(true)
        }
    })

    it("ignores endPath / clip-only paths", () => {
        expect(new OpList().path(OPS.endPath, ...rect(0, 0, 10, 10)).run().graphics).toEqual([])
    })
})

const fillRect = (x1: number, y1: number, x2: number, y2: number, gray = 0): Graphic => ({
    page: 1,
    kind: GraphicKind.FilledRect,
    x1_q: x1,
    y1_q: y1,
    x2_q: x2,
    y2_q: y2,
    gray,
})

describe("clipping (PDF-3)", () => {
    it("cuts fills to a `re W n` clip and restores the clip with Q", () => {
        const g = new OpList()
            .op(OPS.save)
            .op(OPS.clip, [])
            .path(OPS.endPath, ...rect(100, 700, 200, 20))
            .op(OPS.setFillRGBColor, ["#000000"])
            .path(OPS.fill, ...rect(0, 0, 600, 800))
            .op(OPS.restore)
            .path(OPS.fill, ...rect(0, 0, 50, 50))
            .run()
        expect(g.graphics).toEqual([fillRect(1000, 7000, 3000, 7200), fillRect(0, 0, 500, 500)])
    })

    it("applies a clip only after the path that sets it has been painted (`W f`)", () => {
        const g = new OpList()
            .op(OPS.setFillRGBColor, ["#000000"])
            .op(OPS.clip, [])
            .path(OPS.fill, ...rect(0, 0, 100, 100))
            .path(OPS.fill, ...rect(50, 50, 200, 200))
            .run()
        expect(g.graphics).toEqual([fillRect(0, 0, 1000, 1000), fillRect(500, 500, 1000, 1000)])
    })

    it("drops what lies completely outside the clip and splits partly clipped strokes into lines", () => {
        const g = new OpList()
            .op(OPS.clip, [])
            .path(OPS.endPath, ...rect(100, 100, 100, 100))
            .path(OPS.fill, ...rect(300, 300, 10, 10)) // outside
            .path(OPS.stroke, M, 0, 150, L, 400, 150) // crosses the clip
            .path(OPS.stroke, ...rect(120, 120, 20, 20)) // inside: stays a stroked rect
            .path(OPS.stroke, ...rect(150, 150, 100, 100)) // partly outside: visible edges only
            .run()
        expect(g.graphics).toEqual([
            { page: 1, kind: GraphicKind.Line, x1_q: 995, y1_q: 1500, x2_q: 2005, y2_q: 1500, strokeW_q: 10 },
            { page: 1, kind: GraphicKind.StrokedRect, x1_q: 1200, y1_q: 1200, x2_q: 1400, y2_q: 1400, strokeW_q: 10 },
            { page: 1, kind: GraphicKind.Line, x1_q: 1500, y1_q: 1500, x2_q: 2005, y2_q: 1500, strokeW_q: 10 },
            { page: 1, kind: GraphicKind.Line, x1_q: 1500, y1_q: 2005, x2_q: 1500, y2_q: 1500, strokeW_q: 10 },
        ])
    })

    it("uses the bounding box (control points included) of a non-rectangular clip — never smaller than the real clip", () => {
        const g = new OpList()
            .op(OPS.clip, [])
            .path(OPS.endPath, M, 100, 100, C, 100, 300, 300, 300, 300, 100, Z)
            .op(OPS.setFillRGBColor, ["#000000"])
            .path(OPS.fill, ...rect(0, 0, 600, 800))
            .run()
        expect(g.graphics).toEqual([fillRect(1000, 1000, 3000, 3000)])
    })

    it("clips form content to the form /BBox (after /Matrix) and to a transparency group bbox", () => {
        const g = new OpList()
            .op(OPS.setFillRGBColor, ["#000000"])
            .op(OPS.paintFormXObjectBegin, [new Float32Array([2, 0, 0, 2, 100, 100]), new Float32Array([0, 0, 10, 10])])
            .path(OPS.fill, ...rect(0, 0, 600, 800))
            .op(OPS.paintFormXObjectEnd, [])
            .op(OPS.beginGroup, [{ bbox: [0, 0, 5, 5], matrix: null }])
            .op(OPS.paintFormXObjectBegin, [null, null])
            .path(OPS.fill, ...rect(0, 0, 600, 800))
            .op(OPS.paintFormXObjectEnd, [])
            .path(OPS.fill, ...rect(500, 500, 10, 10)) // after the forms: unclipped again
            .run()
        expect(g.graphics).toEqual([
            fillRect(1000, 1000, 1200, 1200),
            fillRect(0, 0, 50, 50),
            fillRect(5000, 5000, 5100, 5100),
        ])
    })
})

describe("optional content (PDF-3)", () => {
    const hiddenIds = new Set(["L1"])
    const isOcVisible = (data: unknown) => !hiddenIds.has((data as { id?: string } | null)?.id ?? "")

    it("emits nothing inside hidden optional content (nested sequences too) and records each OC marker", () => {
        const g = new OpList()
            .op(OPS.setFillRGBColor, ["#000000"])
            .op(OPS.beginMarkedContentProps, ["OC", { type: "OCG", id: "L1" }])
            .path(OPS.fill, ...rect(0, 0, 10, 10))
            .op(OPS.beginMarkedContent, ["Span"])
            .path(OPS.fill, ...rect(20, 0, 10, 10))
            .op(OPS.endMarkedContent, [])
            .op(OPS.beginMarkedContentProps, ["OC", { type: "OCG", id: "L2" }]) // visible group inside a hidden one
            .op(OPS.paintImageXObject, [])
            .path(OPS.fill, ...rect(40, 0, 10, 10))
            .op(OPS.endMarkedContent, [])
            .op(OPS.endMarkedContent, [])
            .op(OPS.beginMarkedContentProps, ["OC", { type: "OCG", id: "L2" }])
            .path(OPS.fill, ...rect(60, 0, 10, 10))
            .op(OPS.endMarkedContent, [])
            .op(OPS.beginMarkedContentProps, ["Artifact", null])
            .path(OPS.fill, ...rect(80, 0, 10, 10))
            .op(OPS.endMarkedContent, [])
            .run(VP, H, { isOcVisible })
        expect(g.graphics).toEqual([fillRect(600, 0, 700, 100), fillRect(800, 0, 900, 100)])
        expect(g.ocMarkerHidden).toEqual([true, true, false])
        expect(g.hasImages).toBe(false)
    })

    it("treats content as visible when the visibility callback fails or is absent", () => {
        const ops = new OpList()
            .op(OPS.beginMarkedContentProps, ["OC", { type: "OCG", id: "L1" }])
            .path(OPS.fill, ...rect(0, 0, 10, 10))
            .op(OPS.endMarkedContent, [])
        expect(ops.run().graphics).toHaveLength(1)
        expect(
            ops.run(VP, H, {
                isOcVisible: () => {
                    throw new Error("bad config")
                },
            }).graphics,
        ).toHaveLength(1)
    })
})

describe("fill subpath overlap check (PDF-5)", () => {
    const box = (x1: number, y1: number, w: number, h: number) => ({ x1, y1, x2: x1 + w, y2: y1 + h })
    const brute = (rs: ReadonlyArray<{ x1: number; y1: number; x2: number; y2: number }>) => {
        const E = 0.01
        for (let i = 0; i < rs.length; i += 1) {
            for (let j = i + 1; j < rs.length; j += 1) {
                const a = rs[i] as (typeof rs)[number]
                const b = rs[j] as (typeof rs)[number]
                if (a.x1 < b.x2 - E && b.x1 < a.x2 - E && a.y1 < b.y2 - E && b.y1 < a.y2 - E) return true
            }
        }
        return false
    }

    it("agrees with the pairwise rule on random rectangle sets", () => {
        let seed = 12345
        const rnd = () => {
            seed = (seed * 1103515245 + 12345) & 0x7fffffff
            return seed / 0x7fffffff
        }
        let overlaps = 0
        for (let t = 0; t < 400; t += 1) {
            const n = 2 + Math.floor(rnd() * 12)
            const rs = Array.from({ length: n }, () =>
                box(
                    Math.round(rnd() * 100) / 2,
                    Math.round(rnd() * 100) / 2,
                    0.02 + Math.round(rnd() * 20) / 2,
                    0.02 + Math.round(rnd() * 20) / 2,
                ),
            )
            const want = brute(rs)
            if (want) overlaps += 1
            expect(hasOverlappingRects(rs), JSON.stringify(rs)).toBe(want)
        }
        expect(overlaps).toBeGreaterThan(50)
        expect(overlaps).toBeLessThan(400)
        // Touching edges (within EPS) do not overlap; a hole does.
        expect(hasOverlappingRects([box(0, 0, 10, 10), box(10, 0, 10, 10), box(0, 10, 10, 10)])).toBe(false)
        expect(hasOverlappingRects([box(0, 0, 100, 100), box(10, 10, 20, 20)])).toBe(true)
    })

    it("handles a fill made of 100 000 disjoint rectangles in near-linear time", { timeout: 30_000 }, () => {
        const buf: number[] = []
        for (let i = 0; i < 100_000; i += 1)
            for (const v of rect((i % 500) * 1.2, Math.floor(i / 500) * 4, 1, 3)) buf.push(v)
        const ops = new OpList().pathBuf(OPS.fill, buf)
        const t0 = performance.now()
        let count = 0
        const res = ops.run(VP, H, {
            emit: () => {
                count += 1
            },
        })
        expect(performance.now() - t0).toBeLessThan(20_000) // the pairwise check needed ~5·10⁹ tests here (minutes); 20 s leaves room for a loaded parallel run
        expect(count).toBe(100_000)
        expect(res.graphics).toEqual([]) // delivered through emit, not stored
    })

    it("calls the checkpoint while walking long operator lists (and stops when it throws)", () => {
        const ops = new OpList()
        for (let i = 0; i < 200_000; i += 1) ops.op(OPS.save).op(OPS.restore)
        let calls = 0
        expect(() =>
            ops.run(VP, H, {
                checkpoint: () => {
                    calls += 1
                    if (calls === 3) throw new Error("deadline")
                },
            }),
        ).toThrow("deadline")
        expect(calls).toBe(3)
    })
})

describe("dark fills under text (PDF-3)", () => {
    const run = (o: Partial<TextRun>): TextRun => ({
        page: 1,
        x_q: 1100,
        y_q: 6050,
        size_qq: 48,
        width_q: 800,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text: "Header",
        ...o,
    })

    it("computes the drawn em box of horizontal, rotated and vertical runs", () => {
        expect(runInkBox(run({}))).toEqual({ x1: 1100, y1: 6050 - 14.4, x2: 1900, y2: 6050 + 105.6 })
        const k1 = runInkBox(run({ orientation: { kind: "quarter", k: 1 } }))
        expect(k1.x1).toBeCloseTo(1100 - 105.6)
        expect(k1.x2).toBeCloseTo(1100 + 14.4)
        expect(k1.y1).toBeCloseTo(6050)
        expect(k1.y2).toBeCloseTo(6850)
        expect(runInkBox(run({ orientation: { kind: "vertical" } }))).toEqual({
            x1: 1040,
            y1: 5250,
            x2: 1160,
            y2: 6050,
        })
    })

    it("drops dark fills covering ≥ 50 % of a run box on the same page, keeps everything else in order", () => {
        const graphics: Graphic[] = [
            { page: 1, kind: GraphicKind.Line, x1_q: 0, y1_q: 0, x2_q: 100, y2_q: 0, strokeW_q: 10 },
            fillRect(1000, 6000, 3000, 6200, 0), // dark header behind the run → dropped
            fillRect(1000, 6000, 3000, 6200, 200), // light → kept
            fillRect(1000, 6030, 4000, 6035, 0), // thin dark rule through the descenders → kept
            { ...fillRect(1000, 6000, 3000, 6200, 0), page: 2 }, // no text on page 2 → kept
            fillRect(1500, 6000, 3000, 6200, 0), // covers 50 % of the run box → dropped
            fillRect(1600, 6000, 3000, 6200, 0), // covers 37.5 % → kept
        ]
        const res = splitDarkFillsUnderText(graphics, [run({})])
        expect(res.dropped).toEqual([graphics[1], graphics[5]])
        expect(res.kept).toEqual([graphics[0], graphics[2], graphics[3], graphics[4], graphics[6]])
        expect(splitDarkFillsUnderText(graphics, []).dropped).toEqual([])
    })
})
