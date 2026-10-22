// GRAPHICS extraction (SPEC §9.1 / §3.7) from a pdfjs operator list with CTM,
// line width, colour and alpha tracking. Only straight lines and axis-aligned
// rectangles are kept; paths containing curves, near-white or transparent paint
// and unknown (pattern) paint are dropped. Clipping (`W n`, form /BBox) and
// hidden optional content are honoured so that nothing invisible in the
// original becomes a visible (possibly page-sized, black) element (PDF-3).

import { type Graphic, GraphicKind, type TextRun } from "@printhash/bsc"

import { applyMatrix, IDENTITY, type Matrix, mul, toMatrix, toQ } from "./geometry"

/** pdfjs `OPS` subset used here (numeric codes are taken from the loaded library). */
export interface OpsTable {
    readonly save: number
    readonly restore: number
    readonly transform: number
    readonly setLineWidth: number
    readonly setGState: number
    readonly setStrokeRGBColor: number
    readonly setFillRGBColor: number
    readonly setStrokeTransparent: number
    readonly setFillTransparent: number
    readonly setStrokeColorN: number
    readonly setFillColorN: number
    readonly paintFormXObjectBegin: number
    readonly paintFormXObjectEnd: number
    readonly beginGroup: number
    readonly clip: number
    readonly eoClip: number
    readonly beginMarkedContent: number
    readonly beginMarkedContentProps: number
    readonly endMarkedContent: number
    readonly constructPath: number
    readonly stroke: number
    readonly closeStroke: number
    readonly fill: number
    readonly eoFill: number
    readonly fillStroke: number
    readonly eoFillStroke: number
    readonly closeFillStroke: number
    readonly closeEOFillStroke: number
    readonly endPath: number
    readonly paintImageXObject: number
    readonly paintImageXObjectRepeat: number
    readonly paintInlineImageXObject: number
    readonly paintInlineImageXObjectGroup: number
    readonly paintImageMaskXObject: number
    readonly paintImageMaskXObjectGroup: number
    readonly paintImageMaskXObjectRepeat: number
    readonly paintSolidColorImageMask: number
}

/** pdfjs DrawOPS (not exported by pdfjs-dist; values fixed by SPEC §9.1). */
export const DrawOPS = { moveTo: 0, lineTo: 1, curveTo: 2, quadraticCurveTo: 3, closePath: 4 } as const

/** Paint with luminance at or above this value (after alpha compositing on white) is dropped. */
export const LIGHT_LUMINANCE = 0.96

/** Coordinate tolerance (pt) for axis alignment / point equality in rectangle detection. */
const EPS = 0.01

/** Operators between two {@link GraphicsContext.checkpoint} calls. */
export const CHECKPOINT_OPS = 65_536

/** Filled rects darker than this (0 = black … 255 = white) must not sit under TEXT (§9.2 draws TEXT in #000000). */
export const DARK_FILL_GRAY = 128
/** A dark fill is dropped when it covers at least this share of a TEXT run's box. */
export const DARK_FILL_COVER = 0.5
/** Pair tests of the dark-fill rule before it gives up (keeps the remaining fills). */
export const DARK_FILL_MAX_TESTS = 20_000_000

type Rgb = readonly [number, number, number]

/** Axis-aligned box in display pt (x1 ≤ x2, y1 ≤ y2 unless empty). */
interface Box {
    readonly x1: number
    readonly y1: number
    readonly x2: number
    readonly y2: number
}

interface GState {
    ctm: Matrix
    lineWidth: number
    /** null = transparent / pattern / unknown paint. */
    stroke: Rgb | null
    fill: Rgb | null
    strokeAlpha: number
    fillAlpha: number
    /**
     * Bounding box (display pt) of the current clipping path, null = unclipped.
     * Always a superset of the real clip region, so clipping never removes
     * anything that is visible in the original.
     */
    clip: Box | null
}

/** A graphic before visibility filtering (page-local, absolute q coordinates). */
export type PageGraphic = Graphic

export interface PageGraphicsResult {
    /** Graphics in drawing order (empty when {@link GraphicsContext.emit} receives them). */
    readonly graphics: PageGraphic[]
    readonly hasImages: boolean
    /**
     * For every `OC` marked-content marker of the operator list, in order: is
     * the content inside it hidden (own group off, or inside hidden content)?
     * Used to hide the matching text items (see `hiddenTextItems`).
     */
    readonly ocMarkerHidden: boolean[]
}

export interface GraphicsContext {
    readonly page: number
    readonly vpTransform: Matrix
    readonly pageHeight: number
    /**
     * Visibility of a pdfjs `beginMarkedContentProps` "OC" payload, e.g.
     * `(data) => optionalContentConfig.isVisible(data)`. Default: visible.
     */
    readonly isOcVisible?: (data: unknown) => boolean
    /** Receives each graphic instead of the returned array (budgeting caller). */
    readonly emit?: (g: PageGraphic) => void
    /** Called every {@link CHECKPOINT_OPS} operators; may throw to stop (deadline / abort). */
    readonly checkpoint?: () => void
}

function parseColor(v: unknown): Rgb | null {
    if (typeof v === "string") {
        const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v)
        if (!m) return null
        return [
            parseInt(m[1] as string, 16) / 255,
            parseInt(m[2] as string, 16) / 255,
            parseInt(m[3] as string, 16) / 255,
        ]
    }
    const arr = v as ArrayLike<unknown> | null
    if (arr && typeof arr.length === "number" && arr.length >= 3) {
        const r = arr[0]
        const g = arr[1]
        const b = arr[2]
        if (typeof r === "number" && typeof g === "number" && typeof b === "number") {
            const clamp = (n: number) => Math.min(1, Math.max(0, n / 255))
            return [clamp(r), clamp(g), clamp(b)]
        }
    }
    return null
}

/** Luminance after compositing `color` with `alpha` over white; null = invisible. */
function effectiveLuminance(color: Rgb | null, alpha: number): number | null {
    if (!color || !(alpha > 0)) return null
    const lum = 0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]
    const a = Math.min(1, alpha)
    const eff = 1 - a * (1 - lum)
    return eff >= LIGHT_LUMINANCE ? null : eff
}

interface SubPath {
    points: Array<[number, number]>
    closed: boolean
}

interface ParsedPath {
    subpaths: SubPath[]
    hasCurve: boolean
}

function parsePath(buf: ArrayLike<number>): ParsedPath {
    const subpaths: SubPath[] = []
    let cur: SubPath | null = null
    let hasCurve = false
    let i = 0
    const n = buf.length
    const startAt = (x: number, y: number): SubPath => {
        const sp: SubPath = { points: [[x, y]], closed: false }
        subpaths.push(sp)
        return sp
    }
    while (i < n) {
        const op = buf[i++]
        switch (op) {
            case DrawOPS.moveTo: {
                const x = buf[i++] as number
                const y = buf[i++] as number
                cur = startAt(x, y)
                break
            }
            case DrawOPS.lineTo: {
                const x = buf[i++] as number
                const y = buf[i++] as number
                if (!cur) {
                    cur = startAt(x, y)
                } else if (cur.closed) {
                    // A segment after closePath starts a new subpath at the closed subpath's start.
                    const start = cur.points[0] as [number, number]
                    cur = startAt(start[0], start[1])
                    cur.points.push([x, y])
                } else {
                    cur.points.push([x, y])
                }
                break
            }
            case DrawOPS.curveTo:
                hasCurve = true
                i += 6
                break
            case DrawOPS.quadraticCurveTo:
                hasCurve = true
                i += 4
                break
            case DrawOPS.closePath:
                if (cur) cur.closed = true
                break
            default:
                // Unknown drawing op: treat the path as unsupported.
                return { subpaths: [], hasCurve: true }
        }
    }
    return { subpaths, hasCurve }
}

const near = (a: number, b: number) => Math.abs(a - b) <= EPS

/** Removes consecutive duplicates and, for closed loops, a trailing copy of the start point. */
function normalizePoints(points: ReadonlyArray<[number, number]>, closed: boolean): Array<[number, number]> {
    const out: Array<[number, number]> = []
    for (const p of points) {
        const last = out[out.length - 1]
        if (!last || !near(last[0], p[0]) || !near(last[1], p[1])) out.push(p)
    }
    if (closed && out.length > 1) {
        const first = out[0] as [number, number]
        const last = out[out.length - 1] as [number, number]
        if (near(first[0], last[0]) && near(first[1], last[1])) out.pop()
    }
    return out
}

/** Axis-aligned rectangle (display pt) described by a closed 4-corner loop, or null. */
function asRect(points: ReadonlyArray<[number, number]>): { x1: number; y1: number; x2: number; y2: number } | null {
    if (points.length !== 4) return null
    for (let i = 0; i < 4; i += 1) {
        const a = points[i] as [number, number]
        const b = points[(i + 1) % 4] as [number, number]
        const horizontal = near(a[1], b[1]) && !near(a[0], b[0])
        const vertical = near(a[0], b[0]) && !near(a[1], b[1])
        if (!horizontal && !vertical) return null
        const c = points[(i + 2) % 4] as [number, number]
        const nextHorizontal = near(b[1], c[1]) && !near(b[0], c[0])
        if (horizontal === nextHorizontal) return null // edges must alternate
    }
    const xs = points.map((p) => p[0])
    const ys = points.map((p) => p[1])
    return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }
}

// biome-ignore lint/correctness/noUnusedVariables: hasOverlappingRects が満たす判定の定義として残す
function rectsOverlap(a: Box, b: Box): boolean {
    return a.x1 < b.x2 - EPS && b.x1 < a.x2 - EPS && a.y1 < b.y2 - EPS && b.y1 < a.y2 - EPS
}

/**
 * True when any two rects overlap by {@link rectsOverlap} — in O(n log n).
 * With hi = x2 − EPS (resp. y2 − EPS) the predicate is the strict overlap of
 * the half-open boxes [x1, hiX) × [y1, hiY); boxes empty in either axis
 * overlap nothing. Sweep by x1: every box still active contains the sweep
 * position, so active boxes pairwise overlap in x and — as long as no overlap
 * was found — are pairwise disjoint in y. Sorted by y1 they are then also
 * sorted by hiY, and a new box overlaps one of them iff the last active box
 * with y1 < its hiY reaches above its y1.
 */
export function hasOverlappingRects(rects: ReadonlyArray<Box>): boolean {
    interface Item {
        readonly x1: number
        readonly hiX: number
        readonly y1: number
        readonly hiY: number
    }
    const items: Item[] = []
    for (const r of rects) {
        const it = { x1: r.x1, hiX: r.x2 - EPS, y1: r.y1, hiY: r.y2 - EPS }
        if (it.hiX > it.x1 && it.hiY > it.y1) items.push(it)
    }
    if (items.length < 2) return false
    items.sort((a, b) => a.x1 - b.x1)
    const active: Item[] = [] // sorted by y1 (pairwise y-disjoint)
    const byHiX: Item[] = [] // the same items, sorted by hiX (expiry order)
    const lowerBound = <T>(arr: T[], key: (t: T) => number, v: number): number => {
        let lo = 0
        let hi = arr.length
        while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (key(arr[mid] as T) < v) lo = mid + 1
            else hi = mid
        }
        return lo
    }
    for (const r of items) {
        // Expire boxes that end at or before the sweep position (they cannot overlap r or anything later).
        let expired = 0
        while (expired < byHiX.length && (byHiX[expired] as Item).hiX <= r.x1) {
            const gone = byHiX[expired] as Item
            let i = lowerBound(active, (a) => a.y1, gone.y1)
            while (active[i] !== gone) i += 1
            active.splice(i, 1)
            expired += 1
        }
        if (expired > 0) byHiX.splice(0, expired)
        const pos = lowerBound(active, (a) => a.y1, r.hiY) // active[0..pos) have y1 < r.hiY
        if (pos > 0 && (active[pos - 1] as Item).hiY > r.y1) return true
        active.splice(
            lowerBound(active, (a) => a.y1, r.y1),
            0,
            r,
        )
        byHiX.splice(
            lowerBound(byHiX, (a) => a.hiX, r.hiX),
            0,
            r,
        )
    }
    return false
}

function intersectBox(a: Box | null, b: Box): Box {
    if (!a) return b
    return { x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2) }
}

function boxOf(points: ReadonlyArray<readonly [number, number]>): Box | null {
    if (points.length === 0) return null
    let x1 = Infinity
    let y1 = Infinity
    let x2 = -Infinity
    let y2 = -Infinity
    for (const [x, y] of points) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null
        if (x < x1) x1 = x
        if (x > x2) x2 = x
        if (y < y1) y1 = y
        if (y > y2) y2 = y
    }
    return { x1, y1, x2, y2 }
}

/** Every coordinate pair of a pdfjs path buffer, curve control points included (their hull contains the curve). */
function pathPoints(buf: ArrayLike<number>): Array<[number, number]> | null {
    const pts: Array<[number, number]> = []
    let i = 0
    const n = buf.length
    const take = (count: number): boolean => {
        for (let k = 0; k < count; k += 1) {
            if (i + 1 >= n) return false
            pts.push([buf[i] as number, buf[i + 1] as number])
            i += 2
        }
        return true
    }
    while (i < n) {
        const op = buf[i++]
        let ok = true
        if (op === DrawOPS.moveTo || op === DrawOPS.lineTo) ok = take(1)
        else if (op === DrawOPS.curveTo) ok = take(3)
        else if (op === DrawOPS.quadraticCurveTo) ok = take(2)
        else if (op !== DrawOPS.closePath) return null
        if (!ok) return null
    }
    return pts
}

/** Liang–Barsky: the part of segment a→b inside `box`, or null. */
function clipSegment(
    a: readonly [number, number],
    b: readonly [number, number],
    box: Box,
): [[number, number], [number, number]] | null {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const p = [-dx, dx, -dy, dy]
    const q = [a[0] - box.x1, box.x2 - a[0], a[1] - box.y1, box.y2 - a[1]]
    let t0 = 0
    let t1 = 1
    for (let i = 0; i < 4; i += 1) {
        const pi = p[i] as number
        const qi = q[i] as number
        if (pi === 0) {
            if (qi < 0) return null
        } else {
            const t = qi / pi
            if (pi < 0) {
                if (t > t1) return null
                if (t > t0) t0 = t
            } else {
                if (t < t0) return null
                if (t < t1) t1 = t
            }
        }
    }
    return [
        [a[0] + t0 * dx, a[1] + t0 * dy],
        [a[0] + t1 * dx, a[1] + t1 * dy],
    ]
}

const expandBox = (b: Box, d: number): Box => ({ x1: b.x1 - d, y1: b.y1 - d, x2: b.x2 + d, y2: b.y2 + d })

/**
 * Walks a pdfjs operator list of one page (obtained with annotations disabled)
 * and returns the GRAPHICS of that page in drawing order, plus whether any image
 * painting operator occurs (quality warning W2). Elements are cut to the
 * current clipping box (`W`/`W*` paths, form /BBox) and nothing inside hidden
 * optional content is emitted.
 */
export function extractPageGraphics(
    fnArray: ArrayLike<number>,
    argsArray: ArrayLike<unknown>,
    OPS: OpsTable,
    ctx: GraphicsContext,
): PageGraphicsResult {
    const graphics: PageGraphic[] = []
    const push = ctx.emit ?? ((g: PageGraphic) => void graphics.push(g))
    let hasImages = false
    const imageOps = new Set<number>([
        OPS.paintImageXObject,
        OPS.paintImageXObjectRepeat,
        OPS.paintInlineImageXObject,
        OPS.paintInlineImageXObjectGroup,
        OPS.paintImageMaskXObject,
        OPS.paintImageMaskXObjectGroup,
        OPS.paintImageMaskXObjectRepeat,
        OPS.paintSolidColorImageMask,
    ])
    const strokeOps = new Set<number>([OPS.stroke, OPS.closeStroke])
    const fillOps = new Set<number>([OPS.fill, OPS.eoFill])
    const bothOps = new Set<number>([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke])

    let st: GState = {
        ctm: IDENTITY,
        lineWidth: 1,
        stroke: [0, 0, 0],
        fill: [0, 0, 0],
        strokeAlpha: 1,
        fillAlpha: 1,
        clip: null,
    }
    const stack: GState[] = []
    const H = ctx.pageHeight
    /** `W`/`W*` seen: the next path (whatever its paint operator) also becomes a clipping path. */
    let pendingClip = false
    /** BBox of the last beginGroup (a transparency-group form passes its bbox there, not to paintFormXObjectBegin). */
    let pendingGroupBBox: unknown = null
    /** Effective "hidden" state of each open marked-content sequence. */
    const mcHidden: boolean[] = []
    const ocMarkerHidden: boolean[] = []
    const isHidden = () => mcHidden.length > 0 && mcHidden[mcHidden.length - 1] === true
    const ocVisible = (data: unknown): boolean => {
        if (!ctx.isOcVisible) return true
        try {
            return ctx.isOcVisible(data) !== false
        } catch {
            return true
        }
    }

    const toDisplay = (m: Matrix, x: number, y: number): [number, number] => {
        const [cx, cy] = applyMatrix(m, x, y)
        return [cx, H - cy]
    }

    /** Intersects the clip with the display box of user-space `points` under `m` (a rect stays exact). */
    const clipTo = (points: ReadonlyArray<readonly [number, number]>, m: Matrix) => {
        const box = boxOf(points.map(([x, y]) => toDisplay(m, x, y)))
        st.clip = box ? intersectBox(st.clip, box) : st.clip
    }

    const emitStroke = (subpaths: SubPath[], total: Matrix) => {
        if (effectiveLuminance(st.stroke, st.strokeAlpha) === null) return
        const scale = Math.sqrt(Math.abs(total[0] * total[3] - total[1] * total[2]))
        const widthPt = st.lineWidth * scale
        const strokeW_q = Math.min(50, Math.max(1, toQ(widthPt)))
        // A stroke centred up to half its width outside the clip is still partly visible.
        const clip = st.clip ? expandBox(st.clip, Math.max(EPS, widthPt / 2)) : null
        if (clip && (clip.x2 < clip.x1 || clip.y2 < clip.y1)) return
        for (const sp of subpaths) {
            const disp = sp.points.map(([x, y]) => toDisplay(total, x, y))
            const first = disp[0] as [number, number]
            const last = disp[disp.length - 1] as [number, number]
            const loops = sp.closed || (disp.length > 2 && near(last[0], first[0]) && near(last[1], first[1]))
            const pts = normalizePoints(disp, loops)
            if (pts.length < 2) continue
            const rect = loops ? asRect(pts) : null
            const rectInside =
                rect &&
                (!clip || (rect.x1 >= clip.x1 && rect.y1 >= clip.y1 && rect.x2 <= clip.x2 && rect.y2 <= clip.y2))
            if (rect && rectInside) {
                const x1 = toQ(rect.x1)
                const y1 = toQ(rect.y1)
                const x2 = toQ(rect.x2)
                const y2 = toQ(rect.y2)
                if (x2 - x1 >= 1 && y2 - y1 >= 1) {
                    push({
                        page: ctx.page,
                        kind: GraphicKind.StrokedRect,
                        x1_q: x1,
                        y1_q: y1,
                        x2_q: x2,
                        y2_q: y2,
                        strokeW_q,
                    })
                    continue
                }
                // Degenerate after quantisation: fall through to line segments.
            }
            // Partly clipped rectangles and everything else: the visible part of each segment.
            const segs = pts.length
            const segCount = loops && pts.length > 2 ? segs : segs - 1
            for (let i = 0; i < segCount; i += 1) {
                let a = pts[i] as [number, number]
                let b = pts[(i + 1) % segs] as [number, number]
                if (clip) {
                    const c = clipSegment(a, b, clip)
                    if (!c) continue
                    ;[a, b] = c
                }
                const x1 = toQ(a[0])
                const y1 = toQ(a[1])
                const x2 = toQ(b[0])
                const y2 = toQ(b[1])
                if (x1 === x2 && y1 === y2) continue
                push({ page: ctx.page, kind: GraphicKind.Line, x1_q: x1, y1_q: y1, x2_q: x2, y2_q: y2, strokeW_q })
            }
        }
    }

    const emitFill = (subpaths: SubPath[], total: Matrix) => {
        const lum = effectiveLuminance(st.fill, st.fillAlpha)
        if (lum === null) return
        const rects: Box[] = []
        for (const sp of subpaths) {
            const pts = normalizePoints(
                sp.points.map(([x, y]) => toDisplay(total, x, y)),
                true,
            )
            if (pts.length < 3) continue // zero-area subpath paints nothing
            const rect = asRect(pts)
            if (!rect) return // non-rectangular fill: drop the whole path
            rects.push(rect)
        }
        // Overlapping subpaths may form holes (even-odd / opposite winding): ambiguous, drop.
        if (hasOverlappingRects(rects)) return
        const gray = Math.min(255, Math.max(0, Math.round(lum * 255)))
        for (const full of rects) {
            const r = st.clip ? intersectBox(st.clip, full) : full
            const x1 = toQ(r.x1)
            const y1 = toQ(r.y1)
            const x2 = toQ(r.x2)
            const y2 = toQ(r.y2)
            if (x2 - x1 < 1 || y2 - y1 < 1) continue
            push({ page: ctx.page, kind: GraphicKind.FilledRect, x1_q: x1, y1_q: y1, x2_q: x2, y2_q: y2, gray })
        }
    }

    const n = fnArray.length
    for (let idx = 0; idx < n; idx += 1) {
        if (ctx.checkpoint && idx % CHECKPOINT_OPS === 0 && idx > 0) ctx.checkpoint()
        const fn = fnArray[idx] as number
        const args = argsArray[idx] as unknown[] | null | undefined
        if (imageOps.has(fn)) {
            if (!isHidden()) hasImages = true
            continue
        }
        switch (fn) {
            case OPS.save:
                stack.push({ ...st })
                break
            case OPS.restore: {
                const prev = stack.pop()
                if (prev) st = prev
                break
            }
            case OPS.transform: {
                const m = toMatrix(args)
                if (m) st.ctm = mul(st.ctm, m)
                break
            }
            case OPS.beginGroup: {
                const opts = args?.[0] as { bbox?: unknown } | null | undefined
                pendingGroupBBox = opts?.bbox ?? null
                break
            }
            case OPS.paintFormXObjectBegin: {
                stack.push({ ...st })
                const m = toMatrix(args?.[0])
                if (m) st.ctm = mul(st.ctm, m)
                // The form's /BBox (in form space, after /Matrix) clips its content.
                const bbox = (args?.[1] ?? pendingGroupBBox) as ArrayLike<unknown> | null | undefined
                pendingGroupBBox = null
                if (bbox && typeof bbox.length === "number" && bbox.length >= 4) {
                    const v = [bbox[0], bbox[1], bbox[2], bbox[3]]
                    if (v.every((x) => typeof x === "number" && Number.isFinite(x))) {
                        const [x1, y1, x2, y2] = v as [number, number, number, number]
                        clipTo(
                            [
                                [x1, y1],
                                [x2, y1],
                                [x2, y2],
                                [x1, y2],
                            ],
                            mul(ctx.vpTransform, st.ctm),
                        )
                    }
                }
                break
            }
            case OPS.paintFormXObjectEnd: {
                const prev = stack.pop()
                if (prev) st = prev
                break
            }
            case OPS.clip:
            case OPS.eoClip:
                pendingClip = true
                break
            case OPS.beginMarkedContent:
                mcHidden.push(isHidden())
                break
            case OPS.beginMarkedContentProps: {
                const parent = isHidden()
                if (args?.[0] === "OC") {
                    const hidden = parent || !ocVisible(args[1])
                    mcHidden.push(hidden)
                    ocMarkerHidden.push(hidden)
                } else {
                    mcHidden.push(parent)
                }
                break
            }
            case OPS.endMarkedContent:
                mcHidden.pop()
                break
            case OPS.setLineWidth: {
                const w = args?.[0]
                if (typeof w === "number" && Number.isFinite(w)) st.lineWidth = Math.abs(w)
                break
            }
            case OPS.setGState: {
                const entries = args?.[0]
                if (Array.isArray(entries)) {
                    for (const e of entries) {
                        if (!Array.isArray(e)) continue
                        const [key, value] = e as [unknown, unknown]
                        if (typeof value !== "number" || !Number.isFinite(value)) continue
                        if (key === "LW") st.lineWidth = Math.abs(value)
                        else if (key === "CA") st.strokeAlpha = value
                        else if (key === "ca") st.fillAlpha = value
                    }
                }
                break
            }
            // The pdfjs evaluator converts every device colour operator to *RGBColor
            // with a "#rrggbb" argument.
            case OPS.setStrokeRGBColor:
                st.stroke = parseColor(args?.[0])
                break
            case OPS.setFillRGBColor:
                st.fill = parseColor(args?.[0])
                break
            case OPS.setStrokeTransparent:
            case OPS.setStrokeColorN:
                st.stroke = null
                break
            case OPS.setFillTransparent:
            case OPS.setFillColorN:
                st.fill = null
                break
            case OPS.constructPath: {
                const paintOp = args?.[0]
                const data = args?.[1] as unknown[] | undefined
                const buf = data?.[0] as ArrayLike<number> | null | undefined
                const total = mul(ctx.vpTransform, st.ctm)
                // Paint with the clip in force, then (PDF: after painting) add this path to the clip.
                const clipping = pendingClip
                pendingClip = false
                if (typeof paintOp === "number" && buf && typeof buf.length === "number") {
                    const isStroke = strokeOps.has(paintOp) || bothOps.has(paintOp)
                    const isFill = fillOps.has(paintOp) || bothOps.has(paintOp)
                    if ((isStroke || isFill) && !isHidden()) {
                        const parsed = parsePath(buf)
                        if (!parsed.hasCurve && parsed.subpaths.length > 0) {
                            if (isFill) emitFill(parsed.subpaths, total)
                            if (isStroke) emitStroke(parsed.subpaths, total)
                        }
                    }
                }
                if (clipping && buf && typeof buf.length === "number") {
                    // Missing or unknown path data keeps the clip as it is (never shrink on doubt).
                    const pts = pathPoints(buf)
                    if (pts && pts.length > 0) clipTo(pts, total)
                }
                break
            }
            default:
                break
        }
    }
    return { graphics, hasImages, ocMarkerHidden }
}

// ---------------------------------------------------------------------------
// Dark fills under TEXT (SPEC §9.2 draws every run in #000000)
// ---------------------------------------------------------------------------

/** Axis-aligned box (q) of the drawn glyphs of a TEXT run: em box −0.12·s … +0.88·s across the baseline. */
export function runInkBox(run: TextRun): Box {
    const s = (run.size_qq * 10) / 4 // q
    const w = run.width_q
    if (run.orientation.kind === "vertical") {
        return { x1: run.x_q - s / 2, y1: run.y_q - w, x2: run.x_q + s / 2, y2: run.y_q }
    }
    const deg = run.orientation.kind === "angle" ? run.orientation.angle_dd / 10 : 90 * run.orientation.k
    const rad = (deg * Math.PI) / 180
    const ux = Math.round(Math.cos(rad) * 1e12) / 1e12
    const uy = Math.round(Math.sin(rad) * 1e12) / 1e12
    const vx = -uy
    const vy = ux
    const corners: Array<[number, number]> = []
    for (const a of [0, w]) {
        for (const b of [-0.12 * s, 0.88 * s]) corners.push([run.x_q + a * ux + b * vx, run.y_q + a * uy + b * vy])
    }
    return boxOf(corners) as Box
}

const area = (b: Box) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)

/**
 * Splits GRAPHICS into the ones to keep and dark filled rects (gray <
 * {@link DARK_FILL_GRAY}) that cover at least {@link DARK_FILL_COVER} of the
 * ink box of a TEXT run on the same page. In the original such text is light
 * on dark (or hidden under the fill); rendered in black (§9.2) it would be
 * unreadable, so the fill is dropped and reported. Bounded by
 * {@link DARK_FILL_MAX_TESTS} pair tests; beyond that the remaining fills are
 * kept unchanged.
 */
export function splitDarkFillsUnderText(
    graphics: ReadonlyArray<Graphic>,
    runs: ReadonlyArray<TextRun>,
): { readonly kept: Graphic[]; readonly dropped: Graphic[] } {
    const darkByPage = new Map<number, number>()
    for (const g of graphics)
        if (g.kind === GraphicKind.FilledRect && g.gray < DARK_FILL_GRAY)
            darkByPage.set(g.page, (darkByPage.get(g.page) ?? 0) + 1)
    if (darkByPage.size === 0) return { kept: [...graphics], dropped: [] }
    const boxesByPage = new Map<number, Box[]>()
    for (const r of runs) {
        if (!darkByPage.has(r.page)) continue
        let list = boxesByPage.get(r.page)
        if (!list) {
            list = []
            boxesByPage.set(r.page, list)
        }
        list.push(runInkBox(r))
    }
    let tests = 0
    const kept: Graphic[] = []
    const dropped: Graphic[] = []
    for (const g of graphics) {
        if (g.kind !== GraphicKind.FilledRect || g.gray >= DARK_FILL_GRAY || tests >= DARK_FILL_MAX_TESTS) {
            kept.push(g)
            continue
        }
        const rect: Box = { x1: g.x1_q, y1: g.y1_q, x2: g.x2_q, y2: g.y2_q }
        let covers = false
        for (const box of boxesByPage.get(g.page) ?? []) {
            tests += 1
            const inter = intersectBox(rect, box)
            if (inter.x2 <= inter.x1 || inter.y2 <= inter.y1) continue
            const a = area(box)
            if (a > 0 && area(inter) >= DARK_FILL_COVER * a) {
                covers = true
                break
            }
        }
        ;(covers ? dropped : kept).push(g)
    }
    return { kept, dropped }
}
