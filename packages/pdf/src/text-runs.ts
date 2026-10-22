// TEXT extraction rules of SPEC §9.1: display-frame geometry of pdfjs text items,
// rotation snapping / arbitrary angle / vertical writing, and the normative
// run-merge rule. Pure functions — no pdfjs dependency.

import type { RunOrientation, TextRun } from "@printhash/bsc"

import { sanitizeText } from "./chars"
import { type Matrix, mul, normDeg, orientationFromAngle, orientationKey, toQ, toQq } from "./geometry"

/** Minimal shape of a pdfjs `TextItem`. */
export interface PdfjsTextItemLike {
    readonly str: string
    readonly transform: ArrayLike<number>
    readonly width: number
    readonly height: number
    readonly fontName: string
}

/** A text item converted to the display frame, before merging (all values in pt). */
export interface RawRun {
    readonly page: number
    /** Origin in display coordinates (pt, origin bottom-left, +y up). */
    readonly x: number
    readonly y: number
    /** Unrounded font size (pt). */
    readonly size: number
    /** Unrounded run direction, degrees in [0, 360). Vertical runs: 270. */
    readonly theta: number
    /** Length along the run direction (pt). */
    len: number
    readonly orientation: RunOrientation
    readonly boldGuess: boolean
    text: string
}

export type ItemDropReason = "empty" | "mirrored" | "degenerate"

/**
 * Vertical origin → baseline origin offset (× size) across the flow for rotated
 * vertical text: centre of the bundled font's em box (ascender 0.88, descender
 * −0.12), the same constant render.ts uses for the watermark.
 */
export const VERTICAL_TO_BASELINE = 0.38

export type ItemConversion =
    | { readonly ok: true; readonly run: RawRun }
    | { readonly ok: false; readonly reason: ItemDropReason; readonly text: string }

export interface ItemContext {
    readonly page: number
    /** `viewport.transform` of `page.getViewport({scale: 1})`. */
    readonly vpTransform: Matrix
    /** `viewport.height` (pt). */
    readonly pageHeight: number
    /** `styles[fontName].vertical`. */
    readonly isVerticalFont: (fontName: string) => boolean
    /** Bold estimate for flags bit2. */
    readonly isBoldFont: (fontName: string) => boolean
}

/**
 * Converts one pdfjs text item (SPEC §9.1):
 * `M = Util.transform(vp.transform, item.transform)`, origin `(M[4], H − M[5])`,
 * `size = hypot(M[2], M[3])`, `θ = atan2(−M[1], M[0])`. Items with a non-positive
 * display-frame determinant (mirrored / degenerate) are dropped.
 */
export function convertTextItem(item: PdfjsTextItemLike, ctx: ItemContext): ItemConversion {
    const text = sanitizeText(item.str)
    if (text.trim() === "") return { ok: false, reason: "empty", text }
    const t = item.transform
    const itemM: Matrix = [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0, t[3] ?? 0, t[4] ?? 0, t[5] ?? 0]
    if (!itemM.every((n) => Number.isFinite(n))) return { ok: false, reason: "degenerate", text }
    const M = mul(ctx.vpTransform, itemM)
    // Display frame (+y up) linear part: a = M0, b = −M1, c = M2, d = −M3.
    const det = M[0] * -M[3] - -M[1] * M[2]
    if (!(det > 0)) return { ok: false, reason: det === 0 ? "degenerate" : "mirrored", text }
    const size = Math.hypot(M[2], M[3])
    if (!(size > 0)) return { ok: false, reason: "degenerate", text }
    const theta = normDeg((Math.atan2(-M[1], M[0]) * 180) / Math.PI)
    // Length scale of the viewport (= UserUnit at scale 1): item widths are user-space lengths.
    const vpScale = Math.hypot(ctx.vpTransform[0], ctx.vpTransform[1])
    const x = M[4]
    const y = ctx.pageHeight - M[5]
    const bold = ctx.isBoldFont(item.fontName)
    const quarter = orientationFromAngle(theta)
    if (ctx.isVerticalFont(item.fontName)) {
        if (quarter.kind === "quarter" && quarter.k === 0) {
            return {
                ok: true,
                run: {
                    page: ctx.page,
                    x,
                    y,
                    size,
                    theta: 270,
                    len: Math.abs(item.height) * vpScale,
                    orientation: { kind: "vertical" },
                    boldGuess: bold,
                    text,
                },
            }
        }
        // A rotated vertical run is treated as horizontal text along its real flow
        // direction φ = θ − 90° (vertical glyphs advance along text-space −y). The
        // pdfjs origin is the vertical origin V (top centre of the first em box),
        // so the baseline origin is moved across the flow by −0.38·s·(cos θ, sin θ):
        // the horizontal em box (−0.12·s … +0.88·s along e_θ) then covers the
        // original column (±s/2 around V). No shift along the flow. The length is
        // the vertical advance pdfjs accumulates in `height`.
        const phi = normDeg(theta - 90)
        const rad = (theta * Math.PI) / 180
        return {
            ok: true,
            run: {
                page: ctx.page,
                x: x - VERTICAL_TO_BASELINE * size * Math.cos(rad),
                y: y - VERTICAL_TO_BASELINE * size * Math.sin(rad),
                size,
                theta: phi,
                len: Math.abs(item.height) * vpScale,
                orientation: orientationFromAngle(phi),
                boldGuess: bold,
                text,
            },
        }
    }
    return {
        ok: true,
        run: {
            page: ctx.page,
            x,
            y,
            size,
            theta,
            len: Math.abs(item.width) * vpScale,
            orientation: quarter,
            boldGuess: bold,
            text,
        },
    }
}

/** The marked-content items of `getTextContent({ includeMarkedContent: true })`. */
interface MarkedContentLike {
    readonly type?: unknown
    readonly tag?: unknown
}

const isOcBegin = (it: unknown): boolean => {
    const m = it as MarkedContentLike | null
    return !!m && m.type === "beginMarkedContentProps" && m.tag === "OC"
}

/**
 * Marks the text-content items that lie inside hidden optional content.
 * pdfjs text markers do not say which group an `/OC … BDC` refers to, so the
 * k-th `OC` marker of the text content is matched with the k-th `OC` marker of
 * the operator list (`ocMarkerHidden` from extractPageGraphics). Both walk the
 * same content streams in the same order; the operator list additionally
 * wraps forms / images that carry their own /OC entry — then the counts differ
 * and nothing is hidden (keeping text is the safe side). Returns null when no
 * item is hidden.
 */
export function hiddenTextItems(
    items: ReadonlyArray<unknown>,
    ocMarkerHidden: ReadonlyArray<boolean>,
): boolean[] | null {
    if (!ocMarkerHidden.includes(true)) return null
    let ocCount = 0
    for (const it of items) if (isOcBegin(it)) ocCount += 1
    if (ocCount !== ocMarkerHidden.length) return null
    const out = new Array<boolean>(items.length).fill(false)
    const stack: boolean[] = []
    let k = 0
    let any = false
    items.forEach((it, i) => {
        const top = stack.length > 0 && stack[stack.length - 1] === true
        const type = (it as MarkedContentLike | null)?.type
        if (type === "beginMarkedContentProps") stack.push(isOcBegin(it) ? top || ocMarkerHidden[k++] === true : top)
        else if (type === "beginMarkedContent") stack.push(top)
        else if (type === "endMarkedContent") stack.pop()
        else if (top) {
            out[i] = true
            any = true
        }
    })
    return any ? out : null
}

/** Orthogonal offset tolerance (pt) for merging horizontal / angled runs. */
export const MERGE_ORTHO_PT = 0.1
/** Gap tolerance factor (× size) for merging. */
export const MERGE_GAP_FACTOR = 0.1
/** x tolerance (pt) for merging vertical runs. */
export const MERGE_VERTICAL_X_PT = 0.05

/**
 * SPEC §9.1 merge predicate: same page, same size_qq, same flags; b's origin seen
 * along R's direction has orthogonal offset ≤ 0.1pt and
 * gap = b.start − (R.start + R.len) ∈ [−0.1·s, 0.1·s]. Vertical runs: x difference
 * ≤ 0.05pt and y continuous (same gap rule, measured downwards).
 * Returns the merged length, or null if the runs must not be merged.
 */
export function mergedLength(r: RawRun, b: RawRun): number | null {
    if (r.page !== b.page) return null
    if (toQq(r.size) !== toQq(b.size)) return null
    if (r.boldGuess !== b.boldGuess) return null
    if (orientationKey(r.orientation) !== orientationKey(b.orientation)) return null
    const s = r.size
    const tol = MERGE_GAP_FACTOR * s
    if (r.orientation.kind === "vertical") {
        if (Math.abs(b.x - r.x) > MERGE_VERTICAL_X_PT) return null
        const along = r.y - b.y
        const gap = along - r.len
        if (gap < -tol || gap > tol) return null
        return Math.max(r.len, along + b.len)
    }
    const rad = (r.theta * Math.PI) / 180
    const ux = Math.cos(rad)
    const uy = Math.sin(rad)
    const dx = b.x - r.x
    const dy = b.y - r.y
    const along = dx * ux + dy * uy
    const ortho = -dx * uy + dy * ux
    if (Math.abs(ortho) > MERGE_ORTHO_PT) return null
    const gap = along - r.len
    if (gap < -tol || gap > tol) return null
    return Math.max(r.len, along + b.len)
}

/** Merges runs in content order (each item is compared with the run built so far). */
export function mergeRuns(items: ReadonlyArray<RawRun>): RawRun[] {
    const out: RawRun[] = []
    let cur: RawRun | null = null
    for (const b of items) {
        if (cur) {
            const len = mergedLength(cur, b)
            if (len !== null) {
                cur.len = len
                cur.text += b.text
                continue
            }
            out.push(cur)
        }
        cur = { ...b }
    }
    if (cur) out.push(cur)
    return out
}

/** Quantises a merged run (SPEC §3.1: absolute values first, then deltas in the codec). */
export function quantizeRun(r: RawRun): TextRun {
    return {
        page: r.page,
        x_q: toQ(r.x),
        y_q: toQ(r.y),
        size_qq: toQq(r.size),
        width_q: Math.max(0, toQ(r.len)),
        orientation: r.orientation,
        boldGuess: r.boldGuess,
        text: r.text,
    }
}
