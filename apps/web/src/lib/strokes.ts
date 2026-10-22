/*
 * 署名と印のベクトル入力（SPEC §3.9、§8.4）。座標は欄の左下を原点、上を +y とした整数の q で、欄の中に収める
 */
import {
    FIELD_POINTS_MAX,
    type Fill,
    STROKE_POINTS_MAX,
    STROKE_POINTS_MIN,
    STROKES_MAX,
    type Stroke,
} from "@printhash/bsc"

export type Point = readonly [number, number]

/* 入力のときだけかける RDP の許容差。§3.9 は 2.5 q まで認める */
export const RDP_EPSILON_Q = 2

export interface PadGeometry {
    readonly padW: number
    readonly padH: number
    readonly offsetX: number
    readonly offsetY: number
    /* CSS px あたりの q */
    readonly scale: number
}

/* 欄と同じ縦横比の描画面を、containerW × maxH の中央に収める（§8.4） */
export function padGeometry(containerW: number, maxH: number, fieldW_q: number, fieldH_q: number): PadGeometry {
    if (!(containerW > 0) || !(maxH > 0) || !(fieldW_q > 0) || !(fieldH_q > 0)) {
        return { padW: 0, padH: 0, offsetX: 0, offsetY: 0, scale: 1 }
    }
    const aspect = fieldW_q / fieldH_q
    let padW = containerW
    let padH = padW / aspect
    if (padH > maxH) {
        padH = maxH
        padW = padH * aspect
    }
    return { padW, padH, offsetX: (containerW - padW) / 2, offsetY: (maxH - padH) / 2, scale: fieldW_q / padW }
}

function clampInt(v: number, lo: number, hi: number): number {
    return Math.min(hi, Math.max(lo, v))
}

/* 描画面の CSS px を欄の q にする。y は上下を返す */
export function cssToFieldQ(
    x: number,
    y: number,
    padW: number,
    padH: number,
    fieldW_q: number,
    fieldH_q: number,
): Point {
    const s = fieldW_q / padW
    const xq = Math.round(x * s)
    const yq = Math.round((padH - y) * s)
    return [clampInt(Number.isFinite(xq) ? xq : 0, 0, fieldW_q), clampInt(Number.isFinite(yq) ? yq : 0, 0, fieldH_q)]
}

export function fieldQToCss(
    xq: number,
    yq: number,
    padW: number,
    padH: number,
    fieldW_q: number,
): readonly [number, number] {
    const s = fieldW_q / padW
    return [xq / s, padH - yq / s]
}

function perpDistance(p: Point, a: Point, b: Point): number {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1])
    return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / Math.hypot(dx, dy)
}

/*
 * キーボードでのペンの移動。矢印で欄の幅の 1/24、高さの 1/12 ずつ（Shift で 4 倍）。動かないキーでは null
 */
export function keyboardPenStep(
    cursor: Point,
    key: string,
    shift: boolean,
    fieldW_q: number,
    fieldH_q: number,
): Point | null {
    const big = shift ? 4 : 1
    const stepX = Math.max(1, Math.round(fieldW_q / 24)) * big
    const stepY = Math.max(1, Math.round(fieldH_q / 12)) * big
    let [x, y] = cursor
    switch (key) {
        case "ArrowLeft":
            x -= stepX
            break
        case "ArrowRight":
            x += stepX
            break
        case "ArrowUp":
            y += stepY
            break
        case "ArrowDown":
            y -= stepY
            break
        default:
            return null
    }
    return [Math.min(fieldW_q, Math.max(0, x)), Math.min(fieldH_q, Math.max(0, y))]
}

/* Ramer–Douglas–Peucker。両端は残し、2 点の線（同じ点 2 つのタップも）はそのまま返す */
export function simplifyStroke(points: ReadonlyArray<Point>, epsilon: number = RDP_EPSILON_Q): Point[] {
    if (points.length <= 2 || epsilon <= 0) return points.slice()
    const keep = new Uint8Array(points.length)
    keep[0] = 1
    keep[points.length - 1] = 1
    const stack: Array<[number, number]> = [[0, points.length - 1]]
    while (stack.length > 0) {
        const [lo, hi] = stack.pop() as [number, number]
        let maxD = -1
        let idx = -1
        for (let i = lo + 1; i < hi; i++) {
            const d = perpDistance(points[i] as Point, points[lo] as Point, points[hi] as Point)
            if (d > maxD) {
                maxD = d
                idx = i
            }
        }
        if (idx !== -1 && maxD > epsilon) {
            keep[idx] = 1
            stack.push([lo, idx], [idx, hi])
        }
    }
    const out: Point[] = []
    for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i] as Point)
    return out
}

export function countPoints(strokes: ReadonlyArray<Stroke>): number {
    let n = 0
    for (const s of strokes) n += s.length
    return n
}

/* §3.9 の確かめ。問題があればその説明、無ければ null */
export function validateStrokes(strokes: ReadonlyArray<Stroke>, fieldW_q: number, fieldH_q: number): string | null {
    if (strokes.length < 1) return "no strokes"
    if (strokes.length > STROKES_MAX) return `more than ${STROKES_MAX} strokes`
    let total = 0
    for (const s of strokes) {
        if (s.length < STROKE_POINTS_MIN || s.length > STROKE_POINTS_MAX) return "stroke point count out of range"
        for (const [x, y] of s) {
            if (!Number.isInteger(x) || !Number.isInteger(y)) return "non-integer point"
            if (x < 0 || x > fieldW_q || y < 0 || y > fieldH_q) return "point outside the field"
        }
        total += s.length
    }
    if (total > FIELD_POINTS_MAX) return `more than ${FIELD_POINTS_MAX} points`
    return null
}

export function strokesFill(fieldIndex: number, strokes: ReadonlyArray<Stroke>): Fill {
    return { fieldIndex, kind: "strokes", strokes: strokes.map((s) => s.map(([x, y]) => [x, y] as const)) }
}

export type RecorderResult = "ok" | "limit"

/*
 * §8.4 の入力の決まり。
 * - 同じ点が続いたら記録しない
 * - タップ（1 点）は同じ点を 2 つにする
 * - 2048 点に達した線は、最後の点から新しい線として続ける
 * - 255 本か欄あたり 16384 点を超えるところで入力を止める
 * - 書き終えた線は RDP（ε = 2 q）で間引く
 */
export class StrokeRecorder {
    private done: Point[][]
    private active: Point[] | null = null
    private limit = false

    constructor(
        readonly fieldW_q: number,
        readonly fieldH_q: number,
        initial: ReadonlyArray<Stroke> = [],
        private readonly epsilon: number = RDP_EPSILON_Q,
    ) {
        this.done = initial.map((s) => s.map(([x, y]) => [x, y] as const))
    }

    strokes(): Stroke[] {
        return this.done.map((s) => s.slice())
    }

    /* 書き終えた線と書いている途中の線。描き直しに使う */
    allForDrawing(): ReadonlyArray<ReadonlyArray<Point>> {
        return this.active === null ? this.done : [...this.done, this.active]
    }

    get drawing(): boolean {
        return this.active !== null
    }

    get limitReached(): boolean {
        return this.limit
    }

    get strokeCount(): number {
        return this.done.length + (this.active === null ? 0 : 1)
    }

    get pointCount(): number {
        return countPoints(this.done) + (this.active?.length ?? 0)
    }

    private clampPoint(p: Point): Point {
        return [clampInt(Math.round(p[0]), 0, this.fieldW_q), clampInt(Math.round(p[1]), 0, this.fieldH_q)]
    }

    /* 線を始める。もう 1 本と 2 点（タップは 2 点にする）の余裕が要る */
    begin(p: Point): RecorderResult {
        if (this.active !== null) this.end()
        if (this.limit || this.done.length + 1 > STROKES_MAX || this.pointCount + 2 > FIELD_POINTS_MAX) {
            this.limit = true
            return "limit"
        }
        this.active = [this.clampPoint(p)]
        return "ok"
    }

    extend(p: Point): RecorderResult {
        const active = this.active
        if (active === null) return this.limit ? "limit" : "ok"
        const q = this.clampPoint(p)
        const last = active[active.length - 1] as Point
        if (last[0] === q[0] && last[1] === q[1]) return "ok"
        if (active.length >= STROKE_POINTS_MAX) {
            // 分けた次の線は最後の点から始まるので、もう 1 本と 2 点の余裕が要る
            if (this.done.length + 2 > STROKES_MAX || this.pointCount + 2 > FIELD_POINTS_MAX) {
                this.limit = true
                this.end()
                return "limit"
            }
            this.done.push(this.finish(active))
            this.active = [last, q]
            return "ok"
        }
        if (this.pointCount + 1 > FIELD_POINTS_MAX) {
            this.limit = true
            this.end()
            return "limit"
        }
        active.push(q)
        return "ok"
    }

    private finish(points: Point[]): Point[] {
        if (points.length === 1) return [points[0] as Point, points[0] as Point]
        return simplifyStroke(points, this.epsilon)
    }

    end(): Stroke[] {
        if (this.active !== null) {
            this.done.push(this.finish(this.active))
            this.active = null
        }
        return this.strokes()
    }

    undo(): Stroke[] {
        this.active = null
        this.done.pop()
        this.limit = false
        return this.strokes()
    }

    clear(): Stroke[] {
        this.active = null
        this.done = []
        this.limit = false
        return []
    }
}
