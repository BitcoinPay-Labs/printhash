// Affine helpers, quantisation and the SPEC §3.13 visibility predicates.

import { type Graphic, GraphicKind, type Page, type RunOrientation } from "@printhash/bsc"

/** PDF affine matrix [a b c d e f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix = readonly [number, number, number, number, number, number]

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** m1 × m2 (apply m2 first, then m1) — identical to pdfjs `Util.transform(m1, m2)`. */
export function mul(m1: Matrix, m2: Matrix): Matrix {
    return [
        m1[0] * m2[0] + m1[2] * m2[1],
        m1[1] * m2[0] + m1[3] * m2[1],
        m1[0] * m2[2] + m1[2] * m2[3],
        m1[1] * m2[2] + m1[3] * m2[3],
        m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
        m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ]
}

export function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

/** Coerces a pdfjs matrix-like (Array / Float32Array) to a {@link Matrix}; null if malformed. */
export function toMatrix(v: unknown): Matrix | null {
    if (v === null || v === undefined) return null
    const arr = v as ArrayLike<unknown>
    if (typeof arr.length !== "number" || arr.length < 6) return null
    const out: number[] = []
    for (let i = 0; i < 6; i += 1) {
        const n = arr[i]
        if (typeof n !== "number" || !Number.isFinite(n)) return null
        out.push(n)
    }
    return out as unknown as Matrix
}

/** pt → q (1/10 pt), SPEC §3.1 quantisation of an absolute value. */
export function toQ(v: number): number {
    return Math.round(v * 10)
}

/** pt → qq (1/4 pt). */
export function toQq(v: number): number {
    return Math.round(v * 4)
}

/** Normalises degrees into [0, 360). */
export function normDeg(deg: number): number {
    const r = deg % 360
    const n = r < 0 ? r + 360 : r
    // `+ 0` turns −0 into +0.
    return n >= 360 ? 0 : n + 0
}

/** Tolerance (degrees) for snapping an angle to a multiple of 90° (SPEC §9.1). */
export const QUARTER_SNAP_DEG = 0.5

/** Horizontal-run orientation from a display-frame angle (SPEC §9.1 snapping rule). */
export function orientationFromAngle(thetaDeg: number): RunOrientation {
    const t = normDeg(thetaDeg)
    const k = Math.round(t / 90)
    if (Math.abs(t - k * 90) <= QUARTER_SNAP_DEG) {
        return { kind: "quarter", k: (((k % 4) + 4) % 4) as 0 | 1 | 2 | 3 }
    }
    const dd = Math.round(t * 10) % 3600
    return { kind: "angle", angle_dd: dd }
}

/** Stable comparison key of an orientation (same key ⇔ same flags/angle). */
export function orientationKey(o: RunOrientation): string {
    switch (o.kind) {
        case "quarter":
            return `q${o.k}`
        case "angle":
            return `a${o.angle_dd}`
        case "vertical":
            return "v"
    }
}

const QUARTER_UNIT: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
]

interface RunBox {
    readonly x_q: number
    readonly y_q: number
    readonly size_qq: number
    readonly width_q: number
    readonly orientation: RunOrientation
}

/**
 * SPEC §3.13-4: the four corners P, P+w·u, P+sz·v, P+w·u+sz·v of a TEXT run box
 * lie in 0..W_q × 0..H_q. Quarter turns and vertical runs are checked exactly
 * with doubled integers; arbitrary angles use floating trigonometry with
 * `angleToleranceQ` (the decoder allows 1q; the extractor passes 0 so whatever
 * it emits is accepted by every conforming decoder).
 */
export function runFitsPage(run: RunBox, page: Page, angleToleranceQ = 1): boolean {
    const { x_q, y_q, size_qq, width_q, orientation } = run
    if (orientation.kind === "angle") {
        const rad = (orientation.angle_dd / 10) * (Math.PI / 180)
        const ux = Math.cos(rad)
        const uy = Math.sin(rad)
        const vx = -uy
        const vy = ux
        const sz = (size_qq * 5) / 2
        const tol = angleToleranceQ
        const corners: Array<[number, number]> = [
            [x_q, y_q],
            [x_q + width_q * ux, y_q + width_q * uy],
            [x_q + sz * vx, y_q + sz * vy],
            [x_q + width_q * ux + sz * vx, y_q + width_q * uy + sz * vy],
        ]
        return corners.every(([cx, cy]) => cx >= -tol && cx <= page.w_q + tol && cy >= -tol && cy <= page.h_q + tol)
    }
    let u: readonly [number, number]
    let v: readonly [number, number]
    if (orientation.kind === "vertical") {
        u = [0, -1]
        v = [1, 0]
    } else {
        u = QUARTER_UNIT[orientation.k] as readonly [number, number]
        v = [-u[1], u[0]]
    }
    // Doubled integer arithmetic: 2·sz = size_qq·5.
    const px = 2 * x_q
    const py = 2 * y_q
    const w2 = 2 * width_q
    const s2 = size_qq * 5
    const W2 = 2 * page.w_q
    const H2 = 2 * page.h_q
    const corners: Array<[number, number]> = [
        [px, py],
        [px + w2 * u[0], py + w2 * u[1]],
        [px + s2 * v[0], py + s2 * v[1]],
        [px + w2 * u[0] + s2 * v[0], py + w2 * u[1] + s2 * v[1]],
    ]
    return corners.every(([cx, cy]) => cx >= 0 && cx <= W2 && cy >= 0 && cy <= H2)
}

/** SPEC §3.7 / §3.13-5: endpoints inside the page and kind-specific shape rules. */
export function graphicIsValid(g: Graphic, page: Page): boolean {
    const inside = (x: number, y: number) => x >= 0 && x <= page.w_q && y >= 0 && y <= page.h_q
    if (!inside(g.x1_q, g.y1_q) || !inside(g.x2_q, g.y2_q)) return false
    if (g.kind === GraphicKind.Line) {
        if (g.x1_q === g.x2_q && g.y1_q === g.y2_q) return false
    } else if (g.x2_q - g.x1_q < 1 || g.y2_q - g.y1_q < 1) {
        return false
    }
    if (g.kind === GraphicKind.FilledRect) return Number.isInteger(g.gray) && g.gray >= 0 && g.gray <= 255
    return Number.isInteger(g.strokeW_q) && g.strokeW_q >= 1 && g.strokeW_q <= 50
}
