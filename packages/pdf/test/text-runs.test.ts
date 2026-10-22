import { describe, expect, it } from "vitest"

import type { Matrix } from "../src/geometry"
import {
    convertTextItem,
    hiddenTextItems,
    type ItemContext,
    mergedLength,
    mergeRuns,
    quantizeRun,
    type RawRun,
} from "../src/text-runs"

const H = 800
/** viewport.transform of an unrotated 600×800 page at scale 1. */
const VP0: Matrix = [1, 0, 0, -1, 0, H]

const ctx = (over: Partial<ItemContext> = {}): ItemContext => ({
    page: 1,
    vpTransform: VP0,
    pageHeight: H,
    isVerticalFont: () => false,
    isBoldFont: () => false,
    ...over,
})

const item = (str: string, transform: number[], width = 20, height = 10, fontName = "f1") => ({
    str,
    transform,
    width,
    height,
    fontName,
})

describe("convertTextItem (SPEC §9.1)", () => {
    it("maps origin, size, width to the display frame", () => {
        const c = convertTextItem(item("契約", [12, 0, 0, 12, 72.04, 700]), ctx())
        expect(c.ok).toBe(true)
        if (!c.ok) return
        expect(c.run.x).toBeCloseTo(72.04)
        expect(c.run.y).toBeCloseTo(700)
        expect(c.run.size).toBeCloseTo(12)
        expect(c.run.len).toBe(20)
        expect(c.run.orientation).toEqual({ kind: "quarter", k: 0 })
        expect(quantizeRun(c.run)).toMatchObject({ x_q: 720, y_q: 7000, size_qq: 48, width_q: 200 })
    })

    it("drops whitespace-only and mirrored items, sanitises forbidden characters", () => {
        expect(convertTextItem(item("  ", [12, 0, 0, 12, 0, 0]), ctx())).toMatchObject({ ok: false, reason: "empty" })
        expect(convertTextItem(item("\u0007\t", [12, 0, 0, 12, 0, 0]), ctx())).toMatchObject({
            ok: false,
            reason: "empty",
        })
        expect(convertTextItem(item("鏡", [-12, 0, 0, 12, 100, 100]), ctx())).toMatchObject({
            ok: false,
            reason: "mirrored",
        })
        expect(convertTextItem(item("退", [0, 0, 0, 0, 100, 100]), ctx())).toMatchObject({
            ok: false,
            reason: "degenerate",
        })
        const c = convertTextItem(item("A\u0007B\tC", [10, 0, 0, 10, 0, 0]), ctx())
        expect(c.ok && c.run.text).toBe("AB C")
    })

    it("snaps near-quarter angles and keeps others as angle_dd", () => {
        const rot = (deg: number, s = 10) => {
            const r = (deg * Math.PI) / 180
            return [s * Math.cos(r), s * Math.sin(r), -s * Math.sin(r), s * Math.cos(r), 300, 300]
        }
        const at = (deg: number) => {
            const c = convertTextItem(item("字", rot(deg)), ctx())
            if (!c.ok) throw new Error("dropped")
            return c.run.orientation
        }
        expect(at(0.3)).toEqual({ kind: "quarter", k: 0 })
        expect(at(90)).toEqual({ kind: "quarter", k: 1 })
        expect(at(-90)).toEqual({ kind: "quarter", k: 3 })
        expect(at(30)).toEqual({ kind: "angle", angle_dd: 300 })
        expect(at(0.7)).toEqual({ kind: "angle", angle_dd: 7 })
    })

    it("applies the page rotation through the viewport transform", () => {
        // /Rotate 90 on a 600×400 page: vp.transform = [0, 1, 1, 0, 0, 0], display H = 600.
        const c = convertTextItem(item("回転", [14, 0, 0, 14, 100, 200], 28), {
            ...ctx(),
            vpTransform: [0, 1, 1, 0, 0, 0],
            pageHeight: 600,
        })
        expect(c.ok).toBe(true)
        if (!c.ok) return
        expect(quantizeRun(c.run)).toMatchObject({
            x_q: 2000,
            y_q: 5000,
            size_qq: 56,
            width_q: 280,
            orientation: { kind: "quarter", k: 3 },
        })
    })

    it("scales item widths by UserUnit", () => {
        const c = convertTextItem(item("大", [10, 0, 0, 10, 10, 10], 10), {
            ...ctx(),
            vpTransform: [2, 0, 0, -2, 0, 1600],
            pageHeight: 1600,
        })
        expect(c.ok && quantizeRun(c.run)).toMatchObject({ size_qq: 80, width_q: 200, x_q: 200, y_q: 200 })
    })

    it("marks vertical fonts with bit4 and uses the vertical advance", () => {
        const c = convertTextItem(item("縦書き", [12, 0, 0, 12, 400, 450], 12, 36), ctx({ isVerticalFont: () => true }))
        expect(c.ok && quantizeRun(c.run)).toMatchObject({
            x_q: 4000,
            y_q: 4500,
            width_q: 360,
            orientation: { kind: "vertical" },
        })
    })

    it("treats a rotated vertical run as horizontal text along its flow direction θ − 90° (PDF-4)", () => {
        // Text-space +x points up (θ = 90°), so the vertical glyphs (text-space −y)
        // flow to the right: k = 0, baseline 0.38·s below the vertical origin.
        const c = convertTextItem(item("縦", [0, 12, -12, 0, 100, 100], 12, 36), ctx({ isVerticalFont: () => true }))
        expect(c.ok).toBe(true)
        if (!c.ok) return
        expect(c.run.theta).toBeCloseTo(0)
        expect(c.run.x).toBeCloseTo(100)
        expect(c.run.y).toBeCloseTo(100 - 0.38 * 12)
        expect(quantizeRun(c.run)).toMatchObject({
            x_q: 1000,
            y_q: 954,
            width_q: 360,
            orientation: { kind: "quarter", k: 0 },
        })
    })

    it("keeps a rotated vertical run inside its original column (/Rotate 90 page, PDF-4)", () => {
        // 500×500 page with /Rotate 90 → vp.transform = [0, 1, 1, 0, 0, 0]; Identity-V
        // text at Tm [1 0 0 1 250 400]: glyph origins (400,250), (388,250), … flow left.
        const c = convertTextItem(item("縦書きの文", [12, 0, 0, 12, 250, 400], 12, 60), {
            ...ctx({ isVerticalFont: () => true }),
            vpTransform: [0, 1, 1, 0, 0, 0],
            pageHeight: 500,
        })
        expect(c.ok).toBe(true)
        if (!c.ok) return
        expect(c.run.theta).toBeCloseTo(180)
        const r = quantizeRun(c.run)
        expect(r).toMatchObject({ x_q: 4000, y_q: 2546, width_q: 600, orientation: { kind: "quarter", k: 2 } })
        // Drawn em box (baseline −0.12·s … +0.88·s along v = (0, −1)) covers x 340..400, y 244..256:
        // the column of the original glyphs (centre y = 250), not a perpendicular line.
        const s = 12
        const yTop = r.y_q / 10 + 0.12 * s
        const yBottom = r.y_q / 10 - 0.88 * s
        expect(yTop).toBeCloseTo(256, 1)
        expect(yBottom).toBeCloseTo(244, 1)
        expect((yTop + yBottom) / 2).toBeCloseTo(250, 1)
        expect(r.x_q - r.width_q).toBe(3400)
    })

    it("merges rotated vertical items along their flow direction", () => {
        const vctx = {
            ...ctx({ isVerticalFont: () => true }),
            vpTransform: [0, 1, 1, 0, 0, 0] as Matrix,
            pageHeight: 500,
        }
        const a = convertTextItem(item("縦書", [12, 0, 0, 12, 250, 400], 12, 24), vctx)
        const b = convertTextItem(item("きの文", [12, 0, 0, 12, 250, 376], 12, 36), vctx)
        expect(a.ok && b.ok).toBe(true)
        if (!a.ok || !b.ok) return
        const merged = mergeRuns([a.run, b.run])
        expect(merged).toHaveLength(1)
        expect(merged[0]?.text).toBe("縦書きの文")
        expect(merged[0]?.len).toBeCloseTo(60)
    })

    it("records the bold estimate", () => {
        const c = convertTextItem(item("B", [10, 0, 0, 10, 0, 0]), ctx({ isBoldFont: (n) => n === "f1" }))
        expect(c.ok && c.run.boldGuess).toBe(true)
    })
})

const raw = (o: Partial<RawRun>): RawRun => ({
    page: 1,
    x: 100,
    y: 500,
    size: 10,
    theta: 0,
    len: 40,
    orientation: { kind: "quarter", k: 0 },
    boldGuess: false,
    text: "あいうえ",
    ...o,
})

describe("run merge rule (SPEC §9.1)", () => {
    it("merges when orthogonal offset ≤ 0.1pt and |gap| ≤ 0.1·s", () => {
        expect(mergedLength(raw({}), raw({ x: 140, text: "お", len: 10 }))).toBe(50)
        expect(mergedLength(raw({}), raw({ x: 140, y: 500.09, len: 10 }))).toBe(50)
        expect(mergedLength(raw({}), raw({ x: 140, y: 500.11, len: 10 }))).toBeNull()
        expect(mergedLength(raw({}), raw({ x: 141, len: 10 }))).toBe(51) // gap = +1 = 0.1·s
        expect(mergedLength(raw({}), raw({ x: 141.01, len: 10 }))).toBeNull()
        expect(mergedLength(raw({}), raw({ x: 139, len: 10 }))).toBe(49) // gap = −1
        expect(mergedLength(raw({}), raw({ x: 138.99, len: 10 }))).toBeNull()
    })

    it("never shrinks the run", () => {
        expect(mergedLength(raw({ len: 40 }), raw({ x: 139.5, len: 0.2 }))).toBe(40)
    })

    it("requires the same page, size_qq and flags", () => {
        expect(mergedLength(raw({}), raw({ x: 140, page: 2 }))).toBeNull()
        expect(mergedLength(raw({}), raw({ x: 140, size: 10.1 }))).toBe(80) // 10.1pt rounds to the same 40qq
        expect(mergedLength(raw({}), raw({ x: 140, size: 10.5 }))).toBeNull()
        expect(mergedLength(raw({}), raw({ x: 140, boldGuess: true }))).toBeNull()
        expect(mergedLength(raw({}), raw({ x: 140, orientation: { kind: "angle", angle_dd: 3 } }))).toBeNull()
    })

    it("measures along the run direction for rotated runs", () => {
        const r = raw({ theta: 90, orientation: { kind: "quarter", k: 1 }, x: 100, y: 100, len: 30 })
        expect(
            mergedLength(r, raw({ theta: 90, orientation: { kind: "quarter", k: 1 }, x: 100.05, y: 130, len: 10 })),
        ).toBeCloseTo(40)
        expect(
            mergedLength(r, raw({ theta: 90, orientation: { kind: "quarter", k: 1 }, x: 100.2, y: 130, len: 10 })),
        ).toBeNull()
        const a = raw({ theta: 45, orientation: { kind: "angle", angle_dd: 450 }, x: 0, y: 0, len: 10 })
        const d = 10 / Math.SQRT2
        expect(
            mergedLength(a, raw({ theta: 45, orientation: { kind: "angle", angle_dd: 450 }, x: d, y: d, len: 5 })),
        ).toBeCloseTo(15)
    })

    it("merges vertical runs only when x differs ≤ 0.05pt and y continues downwards", () => {
        const v = raw({ orientation: { kind: "vertical" }, theta: 270, x: 400, y: 450, len: 24, size: 12 })
        const next = (o: Partial<RawRun>) =>
            raw({ orientation: { kind: "vertical" }, theta: 270, size: 12, len: 12, ...o })
        expect(mergedLength(v, next({ x: 400.04, y: 426 }))).toBe(36)
        expect(mergedLength(v, next({ x: 400.06, y: 426 }))).toBeNull()
        expect(mergedLength(v, next({ x: 400, y: 424 }))).toBeNull() // gap 2 > 1.2
        expect(mergedLength(v, next({ x: 400, y: 427 }))).toBe(35) // gap −1 ≥ −1.2
    })

    it("merges in content order only and concatenates text verbatim", () => {
        const runs = mergeRuns([
            raw({ text: "本契約", len: 30 }),
            raw({ text: "は", x: 130, len: 10 }),
            raw({ text: "別行", y: 480, len: 20 }),
            raw({ text: "と", x: 140, len: 10 }), // continues the first line, but not adjacent in content order
        ])
        expect(runs.map((r) => r.text)).toEqual(["本契約は", "別行", "と"])
        expect(runs[0]?.len).toBe(40)
    })

    it("quantises after merging (absolute values first)", () => {
        const [m] = mergeRuns([raw({ x: 10.04, len: 10.04 }), raw({ x: 20.08, len: 10.04 })])
        expect(m && quantizeRun(m)).toMatchObject({ x_q: 100, width_q: 201 })
    })
})

describe("hiddenTextItems (PDF-3 optional content)", () => {
    const t = (str: string) => ({ str })
    const oc = { type: "beginMarkedContentProps", tag: "OC", id: null }
    const span = { type: "beginMarkedContentProps", tag: "Span", id: "p1_mc0" }
    const bmc = { type: "beginMarkedContent", tag: "Artifact" }
    const end = { type: "endMarkedContent" }

    it("hides the items inside the k-th OC marker when the operator list says it is hidden", () => {
        const items = [
            t("a"),
            oc,
            t("hidden"),
            span,
            t("hidden too"),
            end,
            end,
            oc,
            t("shown"),
            bmc,
            oc,
            t("nested hidden"),
            end,
            end,
            end,
            t("b"),
        ]
        expect(hiddenTextItems(items, [true, false, true])).toEqual(
            items.map((it) => ["hidden", "hidden too", "nested hidden"].includes((it as { str?: string }).str ?? "")),
        )
    })

    it("keeps everything when nothing is hidden or the markers cannot be matched one to one", () => {
        const items = [oc, t("x"), end]
        expect(hiddenTextItems(items, [false])).toBeNull()
        expect(hiddenTextItems(items, [])).toBeNull()
        expect(hiddenTextItems(items, [true, true])).toBeNull() // e.g. a form with its own /OC entry
        expect(hiddenTextItems([oc, end, t("after")], [true])).toBeNull() // hidden marker without text
    })
})
