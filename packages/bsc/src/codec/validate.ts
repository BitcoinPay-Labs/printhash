// SPEC §3.13 strict validation and visibility constraints on the model.
// One validator shared by encoders (before sending) and decoders (after parsing).

import { isValidCompressedPubKey } from "../crypto/keys"
import { isStrictDerSignature } from "../crypto/sign"
import {
    type Doc,
    type Field,
    FieldType,
    type Fill,
    type Graphic,
    GraphicKind,
    type Meta,
    type Page,
    Party,
    type Response,
    ResponseType,
    type Source,
    type TextRun,
} from "../model"
import { bytesEqual } from "./bytes"
import {
    ANGLE_DD_MAX,
    FIELD_MIN_WH_Q,
    FIELD_POINTS_MAX,
    FIELDS_MAX,
    FILE_NAME_MAX_CHARS,
    FILL_VALUE_MAX_CHARS,
    FILLS_POINTS_MAX,
    GRAPHICS_MAX,
    LABEL_MAX_CHARS,
    NAME_MAX_CHARS,
    PAGES_MAX,
    REASON_MAX_CHARS,
    RENDER_PROFILE_V1,
    SIZE_QQ_MAX,
    SIZE_QQ_MIN,
    STROKE_POINTS_MAX,
    STROKE_POINTS_MIN,
    STROKE_W_MAX,
    STROKE_W_MIN,
    STROKES_MAX,
    TEXT_RUNS_MAX,
    TEXT_SIZES_MAX,
    TITLE_MAX_CHARS,
} from "./limits"
import { type CodecError, type CodecResult, codecError, err, ok, type ValidationRule } from "./result"
import { checkStr } from "./str"
import { isSv, isUv } from "./varint"

const OK: CodecResult<void> = ok(undefined)

function issue(rule: ValidationRule, path: string, message: string): CodecError {
    return codecError(rule, path, message)
}

function isU8(n: unknown): n is number {
    return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 255
}

function isBytes(b: unknown, len: number): b is Uint8Array {
    return b instanceof Uint8Array && b.length === len
}

function isSafeInt(n: unknown): n is number {
    return typeof n === "number" && Number.isSafeInteger(n)
}

// ---------------------------------------------------------------------------
// META / SOURCE / PAGES

export function checkMeta(meta: Meta): CodecError | null {
    let p: string | null
    if ((p = checkStr(meta.title, 1, TITLE_MAX_CHARS)) !== null) return issue("CHARS", "meta.title", p)
    if (!isUv(meta.createdAt)) return issue("RANGE", "meta.createdAt", "must be a uv integer")
    if (!isValidCompressedPubKey(meta.issuerPub))
        return issue("RANGE", "meta.issuerPub", "not a valid compressed public key")
    if (!isValidCompressedPubKey(meta.counterpartyPub))
        return issue("RANGE", "meta.counterpartyPub", "not a valid compressed public key")
    if (bytesEqual(meta.issuerPub, meta.counterpartyPub))
        return issue("RANGE", "meta.counterpartyPub", "must differ from issuerPub")
    if ((p = checkStr(meta.issuerName, 0, NAME_MAX_CHARS)) !== null) return issue("CHARS", "meta.issuerName", p)
    if ((p = checkStr(meta.counterpartyName, 0, NAME_MAX_CHARS)) !== null)
        return issue("CHARS", "meta.counterpartyName", p)
    if (!isUv(meta.expiresAt)) return issue("RANGE", "meta.expiresAt", "must be a uv integer")
    if (meta.locale !== 0 && meta.locale !== 1) return issue("RANGE", "meta.locale", "must be 0 (en) or 1 (ja)")
    if (meta.renderProfile !== RENDER_PROFILE_V1) return issue("RANGE", "meta.renderProfile", "must be 1")
    if (typeof meta.anchor !== "object" || meta.anchor === null) return issue("RANGE", "meta.anchor", "missing")
    if (!isBytes(meta.anchor.txid, 32)) return issue("RANGE", "meta.anchor.txid", "must be 32 bytes")
    const v = meta.anchor.vout
    if (!isSafeInt(v) || v < 0 || v > 0xffffffff) return issue("RANGE", "meta.anchor.vout", "must be a u32")
    return null
}

export function checkSource(source: Source): CodecError | null {
    if (!isBytes(source.pdfSha256, 32)) return issue("RANGE", "source.pdfSha256", "must be 32 bytes")
    if (!isUv(source.pdfSize)) return issue("RANGE", "source.pdfSize", "must be a uv integer")
    const p = checkStr(source.fileName, 0, FILE_NAME_MAX_CHARS)
    if (p !== null) return issue("CHARS", "source.fileName", p)
    return null
}

export function checkPages(pages: ReadonlyArray<Page>): CodecError | null {
    if (!Array.isArray(pages) || pages.length < 1 || pages.length > PAGES_MAX)
        return issue("RANGE", "pages", `count must be 1..${PAGES_MAX}`)
    for (let i = 0; i < pages.length; i++) {
        const pg = pages[i]!
        if (!isUv(pg.w_q) || pg.w_q < 1) return issue("RANGE", `pages[${i}].w_q`, "must be a uv ≥ 1")
        if (!isUv(pg.h_q) || pg.h_q < 1) return issue("RANGE", `pages[${i}].h_q`, "must be a uv ≥ 1")
    }
    return null
}

function pageOf(pages: ReadonlyArray<Page>, page: unknown): Page | null {
    if (!isSafeInt(page) || page < 1 || page > pages.length) return null
    return pages[page - 1]!
}

// ---------------------------------------------------------------------------
// TEXT

const QUARTER_U: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
]

/** Coordinates above this use exact BigInt arithmetic for the doubled box test. */
const EXACT_NUMBER_BOUND = 2 ** 49

/**
 * SPEC §3.13 rule 4: the 4 corners P, P+w·u, P+sz·v, P+w·u+sz·v of a run must
 * lie in 0..W_q × 0..H_q. Integer comparison on doubled values; arbitrary
 * angles (trigonometry) are allowed ±1 q.
 */
export function textBoxProblem(run: TextRun, page: Page): string | null {
    const o = run.orientation
    const W = page.w_q
    const H = page.h_q
    const x = run.x_q
    const y = run.y_q
    const w = run.width_q
    const sz5 = run.size_qq * 5 // 2·sz, sz = size_qq·5/2 q
    if (o.kind === "angle") {
        const th = (o.angle_dd * Math.PI) / 1800
        const ux = Math.cos(th)
        const uy = Math.sin(th)
        const vx = -uy
        const vy = ux
        const sz = sz5 / 2
        const xs = [x, x + w * ux, x + sz * vx, x + w * ux + sz * vx]
        const ys = [y, y + w * uy, y + sz * vy, y + w * uy + sz * vy]
        for (let i = 0; i < 4; i++) {
            // ±1 q tolerance, compared on doubled values like the exact case.
            if (2 * xs[i]! < -2 || 2 * xs[i]! > 2 * W + 2) return "text box exceeds the page horizontally"
            if (2 * ys[i]! < -2 || 2 * ys[i]! > 2 * H + 2) return "text box exceeds the page vertically"
        }
        return null
    }
    const [ux, uy] = o.kind === "vertical" ? ([0, -1] as const) : QUARTER_U[o.k]!
    const vx = -uy
    const vy = ux
    const big = Math.max(Math.abs(x), Math.abs(y), w, W, H) > EXACT_NUMBER_BOUND
    if (big) {
        const X = BigInt(x) * 2n
        const Y = BigInt(y) * 2n
        const w2 = BigInt(w) * 2n
        const s5 = BigInt(sz5)
        const W2 = BigInt(W) * 2n
        const H2 = BigInt(H) * 2n
        const cx = [X, X + w2 * BigInt(ux), X + s5 * BigInt(vx), X + w2 * BigInt(ux) + s5 * BigInt(vx)]
        const cy = [Y, Y + w2 * BigInt(uy), Y + s5 * BigInt(vy), Y + w2 * BigInt(uy) + s5 * BigInt(vy)]
        for (let i = 0; i < 4; i++) {
            if (cx[i]! < 0n || cx[i]! > W2) return "text box exceeds the page horizontally"
            if (cy[i]! < 0n || cy[i]! > H2) return "text box exceeds the page vertically"
        }
        return null
    }
    const X = 2 * x
    const Y = 2 * y
    const w2 = 2 * w
    const cx = [X, X + w2 * ux, X + sz5 * vx, X + w2 * ux + sz5 * vx]
    const cy = [Y, Y + w2 * uy, Y + sz5 * vy, Y + w2 * uy + sz5 * vy]
    for (let i = 0; i < 4; i++) {
        if (cx[i]! < 0 || cx[i]! > 2 * W) return "text box exceeds the page horizontally"
        if (cy[i]! < 0 || cy[i]! > 2 * H) return "text box exceeds the page vertically"
    }
    return null
}

/**
 * Element-local checks for one text run (everything except page order,
 * delta ranges and the size-table limit, which depend on neighbours).
 * Usable by the PDF extractor to drop invalid runs.
 */
export function checkTextRun(run: TextRun, pages: ReadonlyArray<Page>, path = "text"): CodecError | null {
    const page = pageOf(pages, run.page)
    if (page === null) return issue("PAGE_REF", `${path}.page`, `page must be 1..${pages.length}`)
    if (!isSafeInt(run.x_q) || !isSafeInt(run.y_q))
        return issue("RANGE", `${path}.origin`, "coordinates must be integers")
    if (!isSafeInt(run.size_qq) || run.size_qq < SIZE_QQ_MIN || run.size_qq > SIZE_QQ_MAX) {
        return issue("RANGE", `${path}.size_qq`, `must be ${SIZE_QQ_MIN}..${SIZE_QQ_MAX}`)
    }
    if (!isUv(run.width_q)) return issue("RANGE", `${path}.width_q`, "must be a uv integer")
    const o = run.orientation
    if (typeof o !== "object" || o === null) return issue("RANGE", `${path}.orientation`, "missing")
    if (o.kind === "quarter") {
        if (o.k !== 0 && o.k !== 1 && o.k !== 2 && o.k !== 3)
            return issue("RANGE", `${path}.orientation.k`, "must be 0..3")
    } else if (o.kind === "angle") {
        if (!isSafeInt(o.angle_dd) || o.angle_dd < 0 || o.angle_dd > ANGLE_DD_MAX) {
            return issue("RANGE", `${path}.orientation.angle_dd`, `must be 0..${ANGLE_DD_MAX}`)
        }
    } else if (o.kind !== "vertical") {
        return issue("RANGE", `${path}.orientation`, "unknown orientation")
    }
    if (typeof run.boldGuess !== "boolean") return issue("RANGE", `${path}.boldGuess`, "must be boolean")
    const p = checkStr(run.text, 1, Number.MAX_SAFE_INTEGER)
    if (p !== null) return issue("CHARS", `${path}.text`, p)
    const box = textBoxProblem(run, page)
    if (box !== null) return issue("TEXT_BOX", path, box)
    return null
}

/** Sorted, de-duplicated size table derived from the runs (the canonical TEXT size table). */
export function textSizeTable(runs: ReadonlyArray<TextRun>): number[] {
    return [...new Set(runs.map((r) => r.size_qq))].sort((a, b) => a - b)
}

function checkTextSection(runs: ReadonlyArray<TextRun>, pages: ReadonlyArray<Page>): CodecError | null {
    if (!Array.isArray(runs)) return issue("RANGE", "text", "must be an array")
    if (runs.length > TEXT_RUNS_MAX) return issue("RANGE", "text", `at most ${TEXT_RUNS_MAX} runs`)
    let prevPage = 1
    let prevX = 0
    let prevY = 0
    const sizes = new Set<number>()
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i]!
        const path = `text[${i}]`
        const e = checkTextRun(run, pages, path)
        if (e !== null) return e
        if (run.page < prevPage) return issue("RANGE", `${path}.page`, "runs must be in non-decreasing page order")
        const restart = i === 0 || run.page !== prevPage
        const dx = run.x_q - (restart ? 0 : prevX)
        const dy = run.y_q - (restart ? 0 : prevY)
        if (!isSv(dx) || !isSv(dy)) return issue("RANGE", `${path}.origin`, "origin delta outside the sv range")
        sizes.add(run.size_qq)
        if (sizes.size > TEXT_SIZES_MAX)
            return issue("RANGE", `${path}.size_qq`, `at most ${TEXT_SIZES_MAX} distinct sizes`)
        prevPage = run.page
        prevX = run.x_q
        prevY = run.y_q
    }
    return null
}

// ---------------------------------------------------------------------------
// GRAPHICS

/** Element-local checks for one graphics element (§3.7, §3.13 rule 5). */
export function checkGraphic(g: Graphic, pages: ReadonlyArray<Page>, path = "graphics"): CodecError | null {
    const page = pageOf(pages, g.page)
    if (page === null) return issue("PAGE_REF", `${path}.page`, `page must be 1..${pages.length}`)
    if (g.kind !== GraphicKind.Line && g.kind !== GraphicKind.StrokedRect && g.kind !== GraphicKind.FilledRect) {
        return issue("RANGE", `${path}.kind`, "must be 1, 2 or 3")
    }
    if (g.kind === GraphicKind.FilledRect) {
        if (!isU8(g.gray)) return issue("RANGE", `${path}.gray`, "must be 0..255")
    } else if (!isSafeInt(g.strokeW_q) || g.strokeW_q < STROKE_W_MIN || g.strokeW_q > STROKE_W_MAX) {
        return issue("RANGE", `${path}.strokeW_q`, `must be ${STROKE_W_MIN}..${STROKE_W_MAX}`)
    }
    const { x1_q, y1_q, x2_q, y2_q } = g
    if (!isSafeInt(x1_q) || !isSafeInt(y1_q) || !isSafeInt(x2_q) || !isSafeInt(y2_q)) {
        return issue("RANGE", path, "coordinates must be integers")
    }
    for (const [vx, vy] of [
        [x1_q, y1_q],
        [x2_q, y2_q],
    ] as const) {
        if (vx < 0 || vx > page.w_q || vy < 0 || vy > page.h_q)
            return issue("GRAPHICS_BOUNDS", path, "end point outside the page")
    }
    const dx2 = x2_q - x1_q
    const dy2 = y2_q - y1_q
    if (g.kind === GraphicKind.Line) {
        if (dx2 === 0 && dy2 === 0) return issue("RANGE", path, "line end points must differ")
    } else if (dx2 < 1 || dy2 < 1) {
        return issue("RANGE", path, "rectangle (x1,y1) must be bottom-left with width and height ≥ 1")
    }
    if (!isSv(dx2) || !isSv(dy2)) return issue("RANGE", path, "second point delta outside the sv range")
    return null
}

function checkGraphicsSection(graphics: ReadonlyArray<Graphic>, pages: ReadonlyArray<Page>): CodecError | null {
    if (!Array.isArray(graphics)) return issue("RANGE", "graphics", "must be an array")
    if (graphics.length > GRAPHICS_MAX) return issue("RANGE", "graphics", `at most ${GRAPHICS_MAX} elements`)
    let prevPage = 1
    let prevX = 0
    let prevY = 0
    for (let i = 0; i < graphics.length; i++) {
        const g = graphics[i]!
        const path = `graphics[${i}]`
        const e = checkGraphic(g, pages, path)
        if (e !== null) return e
        if (g.page < prevPage) return issue("RANGE", `${path}.page`, "elements must be in non-decreasing page order")
        const restart = i === 0 || g.page !== prevPage
        const dx1 = g.x1_q - (restart ? 0 : prevX)
        const dy1 = g.y1_q - (restart ? 0 : prevY)
        if (!isSv(dx1) || !isSv(dy1)) return issue("RANGE", path, "first point delta outside the sv range")
        prevPage = g.page
        prevX = g.x1_q
        prevY = g.y1_q
    }
    return null
}

// ---------------------------------------------------------------------------
// FIELDS

/** Element-local checks for one field (§3.8, §3.13 rule 6). */
export function checkField(f: Field, pages: ReadonlyArray<Page>, path = "fields"): CodecError | null {
    if (
        f.type !== FieldType.Signature &&
        f.type !== FieldType.Text &&
        f.type !== FieldType.Date &&
        f.type !== FieldType.Stamp
    ) {
        return issue("RANGE", `${path}.type`, "must be 1..4")
    }
    if (f.assignee !== Party.Issuer && f.assignee !== Party.Counterparty)
        return issue("RANGE", `${path}.assignee`, "must be 0 or 1")
    const page = pageOf(pages, f.page)
    if (page === null) return issue("PAGE_REF", `${path}.page`, `page must be 1..${pages.length}`)
    if (!isUv(f.x_q) || !isUv(f.y_q)) return issue("RANGE", path, "x_q/y_q must be uv integers")
    if (!isUv(f.w_q) || f.w_q < FIELD_MIN_WH_Q) return issue("RANGE", `${path}.w_q`, `must be ≥ ${FIELD_MIN_WH_Q}`)
    if (!isUv(f.h_q) || f.h_q < FIELD_MIN_WH_Q) return issue("RANGE", `${path}.h_q`, `must be ≥ ${FIELD_MIN_WH_Q}`)
    if (f.x_q > page.w_q || f.w_q > page.w_q - f.x_q || f.y_q > page.h_q || f.h_q > page.h_q - f.y_q) {
        return issue("FIELD_BOUNDS", path, "field rectangle outside the page")
    }
    if (!isUv(f.fontSize_qq)) return issue("RANGE", `${path}.fontSize_qq`, "must be a uv integer")
    if (f.type === FieldType.Signature || f.type === FieldType.Stamp) {
        if (f.fontSize_qq !== 0) return issue("FIELD_BOUNDS", `${path}.fontSize_qq`, "must be 0 for signature/stamp")
    } else if (f.fontSize_qq !== 0 && (f.fontSize_qq < SIZE_QQ_MIN || f.fontSize_qq > SIZE_QQ_MAX)) {
        return issue("RANGE", `${path}.fontSize_qq`, `must be 0 or ${SIZE_QQ_MIN}..${SIZE_QQ_MAX}`)
    }
    if (typeof f.required !== "boolean") return issue("RANGE", `${path}.required`, "must be boolean")
    const p = checkStr(f.label, 0, LABEL_MAX_CHARS)
    if (p !== null) return issue("CHARS", `${path}.label`, p)
    return null
}

function checkFieldsSection(fields: ReadonlyArray<Field>, pages: ReadonlyArray<Page>): CodecError | null {
    if (!Array.isArray(fields)) return issue("RANGE", "fields", "must be an array")
    if (fields.length > FIELDS_MAX) return issue("RANGE", "fields", `at most ${FIELDS_MAX} fields`)
    for (let i = 0; i < fields.length; i++) {
        const e = checkField(fields[i]!, pages, `fields[${i}]`)
        if (e !== null) return e
    }
    return null
}

// ---------------------------------------------------------------------------
// FILLS

/** `^\d{4}-\d{2}-\d{2}$` and an existing proleptic-Gregorian date with year 0001..9999. */
export function isValidDateValue(s: string): boolean {
    const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(s)
    if (m === null) return false
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (y < 1 || mo < 1 || mo > 12 || d < 1) return false
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
    const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]!
    return d <= dim
}

/**
 * SPEC §3.9 / §3.13 rule 7 for one Fills structure.
 *
 * @param filler       Party.Issuer for Doc.FILLS, Party.Counterparty for Response fills
 * @param requireAll   when true, every `required` field assigned to `filler` must be present
 */
export function validateFills(
    fills: ReadonlyArray<Fill>,
    fields: ReadonlyArray<Field>,
    filler: Party,
    requireAll: boolean,
    pathPrefix = "fills",
): CodecResult<void> {
    if (!Array.isArray(fills)) return err(issue("FILL", pathPrefix, "must be an array"))
    let prevIndex = -1
    let totalPoints = 0
    const present = new Set<number>()
    for (let i = 0; i < fills.length; i++) {
        const fill = fills[i]!
        const path = `${pathPrefix}[${i}]`
        const fi = fill.fieldIndex
        if (!isUv(fi) || fi >= fields.length)
            return err(issue("FILL", `${path}.fieldIndex`, "must reference an existing field"))
        if (fi <= prevIndex) return err(issue("FILL", `${path}.fieldIndex`, "fieldIndex must be strictly ascending"))
        prevIndex = fi
        present.add(fi)
        const field = fields[fi]!
        if (field.assignee !== filler)
            return err(issue("FILL", `${path}.fieldIndex`, "field is assigned to the other party"))
        if (fill.kind === "text") {
            if (field.type !== FieldType.Text && field.type !== FieldType.Date) {
                return err(issue("FILL", `${path}.kind`, "text fill requires a text or date field"))
            }
            const p = checkStr(fill.value, 1, FILL_VALUE_MAX_CHARS)
            if (p !== null) return err(issue("CHARS", `${path}.value`, p))
            if (field.type === FieldType.Date && !isValidDateValue(fill.value)) {
                return err(issue("FILL", `${path}.value`, "date must be YYYY-MM-DD and an existing date"))
            }
        } else if (fill.kind === "strokes") {
            if (field.type !== FieldType.Signature && field.type !== FieldType.Stamp) {
                return err(issue("FILL", `${path}.kind`, "strokes fill requires a signature or stamp field"))
            }
            const strokes = fill.strokes
            if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > STROKES_MAX) {
                return err(issue("FILL", `${path}.strokes`, `stroke count must be 1..${STROKES_MAX}`))
            }
            let fieldPoints = 0
            for (let s = 0; s < strokes.length; s++) {
                const stroke = strokes[s]!
                const spath = `${path}.strokes[${s}]`
                if (!Array.isArray(stroke) || stroke.length < STROKE_POINTS_MIN || stroke.length > STROKE_POINTS_MAX) {
                    return err(issue("FILL", spath, `point count must be ${STROKE_POINTS_MIN}..${STROKE_POINTS_MAX}`))
                }
                fieldPoints += stroke.length
                totalPoints += stroke.length
                if (fieldPoints > FIELD_POINTS_MAX)
                    return err(issue("FILL", spath, `more than ${FIELD_POINTS_MAX} points in one field`))
                if (totalPoints > FILLS_POINTS_MAX)
                    return err(issue("FILL", spath, `more than ${FILLS_POINTS_MAX} points in one Fills`))
                let px = 0
                let py = 0
                for (let k = 0; k < stroke.length; k++) {
                    const pt = stroke[k]!
                    const X = pt[0]
                    const Y = pt[1]
                    if (!isSafeInt(X) || !isSafeInt(Y))
                        return err(issue("FILL", `${spath}[${k}]`, "point coordinates must be integers"))
                    if (X < 0 || X > field.w_q || Y < 0 || Y > field.h_q)
                        return err(issue("FILL", `${spath}[${k}]`, "point outside the field"))
                    if (!isSv(X - px) || !isSv(Y - py))
                        return err(issue("RANGE", `${spath}[${k}]`, "point delta outside the sv range"))
                    px = X
                    py = Y
                }
            }
        } else {
            return err(issue("RANGE", `${path}.kind`, "unknown fill kind"))
        }
    }
    if (requireAll) {
        for (let i = 0; i < fields.length; i++) {
            const f = fields[i]!
            if (f.assignee === filler && f.required && !present.has(i)) {
                return err(issue("FILL", `${pathPrefix}`, `required field ${i} is not filled`))
            }
        }
    }
    return OK
}

// ---------------------------------------------------------------------------
// Doc

/**
 * Full SPEC §3.13 validation of a Doc model. Returns the first violation.
 * Used by {@link encodeDoc} before encoding and by {@link decodeDoc} after parsing.
 */
export function validateDoc(doc: Doc): CodecResult<void> {
    if (typeof doc !== "object" || doc === null) return err(issue("FRAME", "doc", "missing"))
    if (doc.version !== 1) return err(issue("FRAME", "version", "Doc version must be 1"))
    let e: CodecError | null
    if ((e = checkMeta(doc.meta)) !== null) return err(e)
    if ((e = checkSource(doc.source)) !== null) return err(e)
    if ((e = checkPages(doc.pages)) !== null) return err(e)
    if ((e = checkTextSection(doc.text, doc.pages)) !== null) return err(e)
    if ((e = checkGraphicsSection(doc.graphics, doc.pages)) !== null) return err(e)
    if ((e = checkFieldsSection(doc.fields, doc.pages)) !== null) return err(e)
    return validateFills(doc.fills, doc.fields, Party.Issuer, true, "fills")
}

// ---------------------------------------------------------------------------
// Response

/** The public key that must sign a response of the given type. */
export function expectedSignerPub(type: ResponseType, doc: Doc): Uint8Array {
    return type === ResponseType.Cancel ? doc.meta.issuerPub : doc.meta.counterpartyPub
}

/** Response checks except the DER shape of sigR (used before signing). */
export function validateResponseUnsigned(resp: Omit<Response, "sigR">, doc: Doc): CodecResult<void> {
    if (typeof resp !== "object" || resp === null) return err(issue("FRAME", "response", "missing"))
    if (resp.version !== 1) return err(issue("FRAME", "response.version", "Response version must be 1"))
    const t = resp.type
    if (t !== ResponseType.Accept && t !== ResponseType.Decline && t !== ResponseType.Cancel) {
        return err(issue("RANGE", "response.type", "must be 1 (ACCEPT), 2 (DECLINE) or 3 (CANCEL)"))
    }
    if (!isBytes(resp.contractTxid, 32)) return err(issue("RANGE", "response.contractTxid", "must be 32 bytes"))
    if (!isBytes(resp.d, 32)) return err(issue("RANGE", "response.d", "must be 32 bytes"))
    if (!isUv(resp.signedAt)) return err(issue("RANGE", "response.signedAt", "must be a uv integer"))
    if (!Array.isArray(resp.fills)) return err(issue("FILL", "response.fills", "must be an array"))
    if (t === ResponseType.Accept) {
        const f = validateFills(resp.fills, doc.fields, Party.Counterparty, true, "response.fills")
        if (!f.ok) return f
    } else if (resp.fills.length !== 0) {
        return err(issue("FILL", "response.fills", "DECLINE/CANCEL must not carry fills"))
    }
    const p = checkStr(resp.reason, 0, REASON_MAX_CHARS)
    if (p !== null) return err(issue("CHARS", "response.reason", p))
    if (!isValidCompressedPubKey(resp.signerPub))
        return err(issue("RANGE", "response.signerPub", "not a valid compressed public key"))
    if (!bytesEqual(resp.signerPub, expectedSignerPub(t, doc))) {
        return err(
            issue(
                "RANGE",
                "response.signerPub",
                t === ResponseType.Cancel
                    ? "CANCEL must be signed by issuerPub"
                    : "ACCEPT/DECLINE must be signed by counterpartyPub",
            ),
        )
    }
    return OK
}

/**
 * Full SPEC §3.13 validation of a Response against its Doc (fills rules,
 * required counterparty fields for ACCEPT, signer key by type, DER shape).
 * Binding checks (contractTxid, D, sigR) are in {@link verifyResponse}.
 */
export function validateResponse(resp: Response, doc: Doc): CodecResult<void> {
    const u = validateResponseUnsigned(resp, doc)
    if (!u.ok) return u
    if (!(resp.sigR instanceof Uint8Array) || !isStrictDerSignature(resp.sigR)) {
        return err(issue("FRAME", "response.sigR", "sigR must be a single strict DER signature"))
    }
    return OK
}
