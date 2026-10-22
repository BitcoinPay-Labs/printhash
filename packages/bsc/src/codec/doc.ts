// SPEC §3.2–§3.9 BSC1 Doc encoder / strict decoder.
// The model (model.ts) carries absolute coordinates; TEXT / GRAPHICS / FILLS
// are delta-encoded here. Encoding is canonical: encodeDoc(decodeDoc(x)) == x.

import {
    type Doc,
    type Field,
    type Fill,
    type Graphic,
    GraphicKind,
    type Meta,
    type Page,
    type RunOrientation,
    type Source,
    type TextRun,
} from "../model"
import { ByteReader, ByteWriter, bytesEqual } from "./bytes"
import { readFills, writeFills } from "./fills"
import {
    ANGLE_DD_MAX,
    FIELDS_MAX,
    FILE_NAME_MAX_CHARS,
    GRAPHICS_MAX,
    LABEL_MAX_CHARS,
    NAME_MAX_CHARS,
    PAGES_MAX,
    RENDER_PROFILE_V1,
    SIZE_QQ_MAX,
    SIZE_QQ_MIN,
    STROKE_W_MAX,
    STROKE_W_MIN,
    TEXT_RUNS_MAX,
    TEXT_SIZES_MAX,
    TITLE_MAX_CHARS,
} from "./limits"
import { type CodecResult, DecodeFailure, err, guard, ok } from "./result"
import { decodeStrBytes, readStr, utf8Encode, writeStr } from "./str"
import { textSizeTable, validateDoc } from "./validate"
import { readSv, readUv, writeSv, writeUv } from "./varint"

export const DOC_VERSION = 1

export const TAG_META = 0x01
export const TAG_SOURCE = 0x02
export const TAG_PAGES = 0x03
export const TAG_TEXT = 0x04
export const TAG_GRAPHICS = 0x05
export const TAG_FIELDS = 0x06
export const TAG_FILLS = 0x07

const REQUIRED_TAGS = [TAG_META, TAG_SOURCE, TAG_PAGES, TAG_TEXT, TAG_FIELDS, TAG_FILLS] as const

const FLAG_K_MASK = 0x03
const FLAG_BOLD = 0x04
const FLAG_ANGLE = 0x08
const FLAG_VERTICAL = 0x10
const FLAG_ALL = 0x1f

// ---------------------------------------------------------------------------
// Encoder

function writeSection(w: ByteWriter, tag: number, body: (b: ByteWriter) => void): void {
    const b = new ByteWriter(256)
    body(b)
    w.u8(tag)
    writeUv(w, b.length)
    w.bytes(b.toBytes())
}

function writeMeta(w: ByteWriter, m: Meta): void {
    writeStr(w, m.title)
    writeUv(w, m.createdAt)
    w.bytes(m.issuerPub)
    w.bytes(m.counterpartyPub)
    writeStr(w, m.issuerName)
    writeStr(w, m.counterpartyName)
    writeUv(w, m.expiresAt)
    w.u8(m.locale)
    writeUv(w, m.renderProfile)
    w.bytes(m.anchor.txid)
    w.u32le(m.anchor.vout)
}

function writeSource(w: ByteWriter, s: Source): void {
    w.bytes(s.pdfSha256)
    writeUv(w, s.pdfSize)
    writeStr(w, s.fileName)
}

function writePages(w: ByteWriter, pages: ReadonlyArray<Page>): void {
    writeUv(w, pages.length)
    for (const p of pages) {
        writeUv(w, p.w_q)
        writeUv(w, p.h_q)
    }
}

function runFlags(run: TextRun): number {
    const o = run.orientation
    let f = run.boldGuess ? FLAG_BOLD : 0
    if (o.kind === "quarter") f |= o.k
    else if (o.kind === "angle") f |= FLAG_ANGLE
    else f |= FLAG_VERTICAL
    return f
}

function writeText(w: ByteWriter, runs: ReadonlyArray<TextRun>): void {
    const sizes = textSizeTable(runs)
    const sizeIndex = new Map<number, number>(sizes.map((s, i) => [s, i]))
    writeUv(w, sizes.length)
    for (const s of sizes) writeUv(w, s)
    writeUv(w, runs.length)
    const texts: Uint8Array[] = []
    let prevPage = 1
    let prevX = 0
    let prevY = 0
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i]!
        const pageDelta = run.page - prevPage
        const restart = i === 0 || pageDelta !== 0
        writeUv(w, pageDelta)
        writeSv(w, run.x_q - (restart ? 0 : prevX))
        writeSv(w, run.y_q - (restart ? 0 : prevY))
        writeUv(w, sizeIndex.get(run.size_qq)!)
        writeUv(w, run.width_q)
        writeUv(w, runFlags(run))
        if (run.orientation.kind === "angle") writeUv(w, run.orientation.angle_dd)
        const t = utf8Encode(run.text)
        writeUv(w, t.length)
        texts.push(t)
        prevPage = run.page
        prevX = run.x_q
        prevY = run.y_q
    }
    for (const t of texts) w.bytes(t)
}

function writeGraphics(w: ByteWriter, graphics: ReadonlyArray<Graphic>): void {
    writeUv(w, graphics.length)
    let prevPage = 1
    let prevX = 0
    let prevY = 0
    for (let i = 0; i < graphics.length; i++) {
        const g = graphics[i]!
        const pageDelta = g.page - prevPage
        const restart = i === 0 || pageDelta !== 0
        writeUv(w, pageDelta)
        w.u8(g.kind)
        writeSv(w, g.x1_q - (restart ? 0 : prevX))
        writeSv(w, g.y1_q - (restart ? 0 : prevY))
        writeSv(w, g.x2_q - g.x1_q)
        writeSv(w, g.y2_q - g.y1_q)
        if (g.kind === GraphicKind.FilledRect) w.u8(g.gray)
        else writeUv(w, g.strokeW_q)
        prevPage = g.page
        prevX = g.x1_q
        prevY = g.y1_q
    }
}

function writeFields(w: ByteWriter, fields: ReadonlyArray<Field>): void {
    writeUv(w, fields.length)
    for (const f of fields) {
        w.u8(f.type)
        w.u8(f.assignee)
        writeUv(w, f.page)
        writeUv(w, f.x_q)
        writeUv(w, f.y_q)
        writeUv(w, f.w_q)
        writeUv(w, f.h_q)
        writeUv(w, f.fontSize_qq)
        w.u8(f.required ? 1 : 0)
        writeStr(w, f.label)
    }
}

/** Encode a Doc that has already passed validateDoc. */
function encodeValidatedDoc(doc: Doc): Uint8Array {
    const w = new ByteWriter(4096)
    w.u8(DOC_VERSION)
    writeSection(w, TAG_META, (b) => writeMeta(b, doc.meta))
    writeSection(w, TAG_SOURCE, (b) => writeSource(b, doc.source))
    writeSection(w, TAG_PAGES, (b) => writePages(b, doc.pages))
    writeSection(w, TAG_TEXT, (b) => writeText(b, doc.text))
    if (doc.graphics.length > 0) writeSection(w, TAG_GRAPHICS, (b) => writeGraphics(b, doc.graphics))
    writeSection(w, TAG_FIELDS, (b) => writeFields(b, doc.fields))
    writeSection(w, TAG_FILLS, (b) => writeFills(b, doc.fills))
    return w.toBytes()
}

/** Validate (SPEC §3.13) and canonically encode a Doc. */
export function encodeDoc(doc: Doc): CodecResult<Uint8Array> {
    return guard(() => {
        const v = validateDoc(doc)
        if (!v.ok) return v
        return ok(encodeValidatedDoc(doc))
    })
}

// ---------------------------------------------------------------------------
// Decoder

function readMeta(r: ByteReader): Meta {
    const title = readStr(r, "meta.title", 1, TITLE_MAX_CHARS)
    const createdAt = readUv(r, "meta.createdAt")
    const issuerPub = r.bytes(33, "meta.issuerPub")
    const counterpartyPub = r.bytes(33, "meta.counterpartyPub")
    const issuerName = readStr(r, "meta.issuerName", 0, NAME_MAX_CHARS)
    const counterpartyName = readStr(r, "meta.counterpartyName", 0, NAME_MAX_CHARS)
    const expiresAt = readUv(r, "meta.expiresAt")
    const locale = r.u8("meta.locale")
    if (locale !== 0 && locale !== 1) throw new DecodeFailure("RANGE", "meta.locale", "must be 0 (en) or 1 (ja)")
    const renderProfile = readUv(r, "meta.renderProfile")
    if (renderProfile !== RENDER_PROFILE_V1) throw new DecodeFailure("RANGE", "meta.renderProfile", "must be 1")
    const txid = r.bytes(32, "meta.anchor.txid")
    const vout = r.u32le("meta.anchor.vout")
    r.expectEnd("meta")
    return {
        title,
        createdAt,
        issuerPub,
        counterpartyPub,
        issuerName,
        counterpartyName,
        expiresAt,
        locale,
        renderProfile: RENDER_PROFILE_V1,
        anchor: { txid, vout },
    }
}

function readSource(r: ByteReader): Source {
    const pdfSha256 = r.bytes(32, "source.pdfSha256")
    const pdfSize = readUv(r, "source.pdfSize")
    const fileName = readStr(r, "source.fileName", 0, FILE_NAME_MAX_CHARS)
    r.expectEnd("source")
    return { pdfSha256, pdfSize, fileName }
}

function readPages(r: ByteReader): Page[] {
    const count = readUv(r, "pages.count")
    if (count < 1 || count > PAGES_MAX) throw new DecodeFailure("RANGE", "pages.count", `must be 1..${PAGES_MAX}`)
    const pages: Page[] = []
    for (let i = 0; i < count; i++) {
        const w_q = readUv(r, `pages[${i}].w_q`)
        const h_q = readUv(r, `pages[${i}].h_q`)
        if (w_q < 1 || h_q < 1) throw new DecodeFailure("RANGE", `pages[${i}]`, "page dimensions must be ≥ 1")
        pages.push({ w_q, h_q })
    }
    r.expectEnd("pages")
    return pages
}

interface RunHeader {
    page: number
    x_q: number
    y_q: number
    size_qq: number
    width_q: number
    orientation: RunOrientation
    boldGuess: boolean
    textLen: number
}

function readText(r: ByteReader, pageCount: number): TextRun[] {
    const nSizes = readUv(r, "text.nSizes")
    if (nSizes > TEXT_SIZES_MAX) throw new DecodeFailure("RANGE", "text.nSizes", `must be 0..${TEXT_SIZES_MAX}`)
    const sizes: number[] = []
    for (let i = 0; i < nSizes; i++) {
        const s = readUv(r, `text.sizes[${i}]`)
        if (s < SIZE_QQ_MIN || s > SIZE_QQ_MAX)
            throw new DecodeFailure("RANGE", `text.sizes[${i}]`, `must be ${SIZE_QQ_MIN}..${SIZE_QQ_MAX}`)
        if (i > 0 && s <= sizes[i - 1]!)
            throw new DecodeFailure("RANGE", `text.sizes[${i}]`, "sizes must be strictly ascending")
        sizes.push(s)
    }
    const nRuns = readUv(r, "text.nRuns")
    if (nRuns > TEXT_RUNS_MAX) throw new DecodeFailure("RANGE", "text.nRuns", `must be 0..${TEXT_RUNS_MAX}`)
    const headers: RunHeader[] = []
    const used = new Uint8Array(nSizes)
    let page = 1
    let x = 0
    let y = 0
    let textTotal = 0
    for (let i = 0; i < nRuns; i++) {
        const path = `text[${i}]`
        const pageDelta = readUv(r, `${path}.pageDelta`)
        page += pageDelta
        if (page > pageCount) throw new DecodeFailure("PAGE_REF", `${path}.page`, `page must be 1..${pageCount}`)
        if (i === 0 || pageDelta !== 0) {
            x = 0
            y = 0
        }
        x += readSv(r, `${path}.dx`)
        y += readSv(r, `${path}.dy`)
        const sizeIdx = readUv(r, `${path}.sizeIdx`)
        if (sizeIdx >= nSizes) throw new DecodeFailure("PAGE_REF", `${path}.sizeIdx`, "sizeIdx must be < nSizes")
        used[sizeIdx] = 1
        const width_q = readUv(r, `${path}.width_q`)
        const flags = readUv(r, `${path}.flags`)
        if (flags > FLAG_ALL) throw new DecodeFailure("RANGE", `${path}.flags`, "undefined flag bits set")
        const k = flags & FLAG_K_MASK
        const angle = (flags & FLAG_ANGLE) !== 0
        const vertical = (flags & FLAG_VERTICAL) !== 0
        let orientation: RunOrientation
        if (angle) {
            if (k !== 0 || vertical)
                throw new DecodeFailure("RANGE", `${path}.flags`, "arbitrary angle requires bit0-1 = 0 and bit4 = 0")
            const angle_dd = readUv(r, `${path}.angle_dd`)
            if (angle_dd > ANGLE_DD_MAX)
                throw new DecodeFailure("RANGE", `${path}.angle_dd`, `must be 0..${ANGLE_DD_MAX}`)
            orientation = { kind: "angle", angle_dd }
        } else if (vertical) {
            if (k !== 0) throw new DecodeFailure("RANGE", `${path}.flags`, "vertical writing requires bit0-1 = 0")
            orientation = { kind: "vertical" }
        } else {
            orientation = { kind: "quarter", k: k as 0 | 1 | 2 | 3 }
        }
        const textLen = readUv(r, `${path}.textLen`)
        if (textLen < 1) throw new DecodeFailure("RANGE", `${path}.textLen`, "must be ≥ 1")
        textTotal += textLen
        if (textTotal > r.remaining)
            throw new DecodeFailure("FRAME", `${path}.textLen`, "text lengths exceed the section")
        headers.push({
            page,
            x_q: x,
            y_q: y,
            size_qq: sizes[sizeIdx]!,
            width_q,
            orientation,
            boldGuess: (flags & FLAG_BOLD) !== 0,
            textLen,
        })
    }
    if (r.remaining !== textTotal)
        throw new DecodeFailure("FRAME", "text.text", "Σ textLen must equal the rest of the section")
    for (let i = 0; i < nSizes; i++) {
        if (used[i] === 0)
            throw new DecodeFailure("RANGE", `text.sizes[${i}]`, "size table entry not used by any run (non-canonical)")
    }
    const runs: TextRun[] = []
    for (let i = 0; i < headers.length; i++) {
        const h = headers[i]!
        const text = decodeStrBytes(r.view(h.textLen), `text[${i}].text`, 1, Number.MAX_SAFE_INTEGER)
        runs.push({
            page: h.page,
            x_q: h.x_q,
            y_q: h.y_q,
            size_qq: h.size_qq,
            width_q: h.width_q,
            orientation: h.orientation,
            boldGuess: h.boldGuess,
            text,
        })
    }
    r.expectEnd("text")
    return runs
}

function readGraphics(r: ByteReader, pageCount: number): Graphic[] {
    const n = readUv(r, "graphics.n")
    if (n < 1 || n > GRAPHICS_MAX)
        throw new DecodeFailure("RANGE", "graphics.n", `must be 1..${GRAPHICS_MAX} (omit the section when empty)`)
    const out: Graphic[] = []
    let page = 1
    let x1 = 0
    let y1 = 0
    for (let i = 0; i < n; i++) {
        const path = `graphics[${i}]`
        const pageDelta = readUv(r, `${path}.pageDelta`)
        page += pageDelta
        if (page > pageCount) throw new DecodeFailure("PAGE_REF", `${path}.page`, `page must be 1..${pageCount}`)
        const kind = r.u8(`${path}.kind`)
        if (kind !== GraphicKind.Line && kind !== GraphicKind.StrokedRect && kind !== GraphicKind.FilledRect) {
            throw new DecodeFailure("RANGE", `${path}.kind`, "must be 1, 2 or 3")
        }
        if (i === 0 || pageDelta !== 0) {
            x1 = 0
            y1 = 0
        }
        x1 += readSv(r, `${path}.dx1`)
        y1 += readSv(r, `${path}.dy1`)
        const x2 = x1 + readSv(r, `${path}.dx2`)
        const y2 = y1 + readSv(r, `${path}.dy2`)
        if (kind === GraphicKind.FilledRect) {
            const gray = r.u8(`${path}.gray`)
            out.push({ page, kind, x1_q: x1, y1_q: y1, x2_q: x2, y2_q: y2, gray })
        } else {
            const strokeW_q = readUv(r, `${path}.strokeW_q`)
            if (strokeW_q < STROKE_W_MIN || strokeW_q > STROKE_W_MAX) {
                throw new DecodeFailure("RANGE", `${path}.strokeW_q`, `must be ${STROKE_W_MIN}..${STROKE_W_MAX}`)
            }
            out.push({ page, kind, x1_q: x1, y1_q: y1, x2_q: x2, y2_q: y2, strokeW_q })
        }
    }
    r.expectEnd("graphics")
    return out
}

function readFields(r: ByteReader): Field[] {
    const n = readUv(r, "fields.n")
    if (n > FIELDS_MAX) throw new DecodeFailure("RANGE", "fields.n", `must be 0..${FIELDS_MAX}`)
    const out: Field[] = []
    for (let i = 0; i < n; i++) {
        const path = `fields[${i}]`
        const type = r.u8(`${path}.type`)
        if (type < 1 || type > 4) throw new DecodeFailure("RANGE", `${path}.type`, "must be 1..4")
        const assignee = r.u8(`${path}.assignee`)
        if (assignee > 1) throw new DecodeFailure("RANGE", `${path}.assignee`, "must be 0 or 1")
        const page = readUv(r, `${path}.page`)
        const x_q = readUv(r, `${path}.x_q`)
        const y_q = readUv(r, `${path}.y_q`)
        const w_q = readUv(r, `${path}.w_q`)
        const h_q = readUv(r, `${path}.h_q`)
        const fontSize_qq = readUv(r, `${path}.fontSize_qq`)
        const required = r.u8(`${path}.required`)
        if (required > 1) throw new DecodeFailure("RANGE", `${path}.required`, "must be 0 or 1")
        const label = readStr(r, `${path}.label`, 0, LABEL_MAX_CHARS)
        out.push({
            type,
            assignee,
            page,
            x_q,
            y_q,
            w_q,
            h_q,
            fontSize_qq,
            required: required === 1,
            label,
        })
    }
    r.expectEnd("fields")
    return out
}

function parseDoc(bytes: Uint8Array): Doc {
    const r = new ByteReader(bytes)
    const version = r.u8("version")
    if (version !== DOC_VERSION) throw new DecodeFailure("FRAME", "version", "Doc version must be 1")
    const bodies = new Map<number, ByteReader>()
    let lastTag = 0
    while (!r.eof()) {
        const at = r.offset
        const tag = r.u8(`section@${at}`)
        if (tag < TAG_META || tag > TAG_FILLS)
            throw new DecodeFailure("FRAME", `section@${at}`, `unknown section tag 0x${tag.toString(16)}`)
        if (tag <= lastTag)
            throw new DecodeFailure("FRAME", `section@${at}`, "section tags must be strictly ascending and unique")
        const len = readUv(r, `section 0x${tag.toString(16)}.len`)
        bodies.set(tag, r.sub(len, `section 0x${tag.toString(16)}`))
        lastTag = tag
    }
    for (const t of REQUIRED_TAGS) {
        if (!bodies.has(t)) throw new DecodeFailure("FRAME", `section 0x${t.toString(16)}`, "required section missing")
    }
    const meta = readMeta(bodies.get(TAG_META)!)
    const source = readSource(bodies.get(TAG_SOURCE)!)
    const pages = readPages(bodies.get(TAG_PAGES)!)
    const text = readText(bodies.get(TAG_TEXT)!, pages.length)
    const gBody = bodies.get(TAG_GRAPHICS)
    const graphics = gBody === undefined ? [] : readGraphics(gBody, pages.length)
    const fields = readFields(bodies.get(TAG_FIELDS)!)
    const fills: Fill[] = readFills(bodies.get(TAG_FILLS)!, fields.length, "fills")
    return { version: 1, meta, source, pages, text, graphics, fields, fills }
}

/**
 * Strictly decode a Doc (SPEC §3.13). Never throws. On success the returned
 * model re-encodes to exactly `bytes` (checked).
 */
export function decodeDoc(bytes: Uint8Array): CodecResult<Doc> {
    return guard(() => {
        const doc = parseDoc(bytes)
        const v = validateDoc(doc)
        if (!v.ok) return v
        if (!bytesEqual(encodeValidatedDoc(doc), bytes)) {
            return err({ rule: "FRAME", path: "doc", message: "non-canonical encoding" })
        }
        return ok(doc)
    })
}
