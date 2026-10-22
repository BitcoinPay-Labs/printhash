// SPEC §3.9 Fills structure (shared by Doc.FILLS and Response fills).

import type { Fill, Stroke } from "../model"
import { type ByteReader, ByteWriter } from "./bytes"
import {
    FIELD_POINTS_MAX,
    FILL_VALUE_MAX_CHARS,
    FILLS_POINTS_MAX,
    STROKE_POINTS_MAX,
    STROKE_POINTS_MIN,
    STROKES_MAX,
} from "./limits"
import { DecodeFailure } from "./result"
import { readStr, writeStr } from "./str"
import { readSv, readUv, writeSv, writeUv } from "./varint"

const KIND_TEXT = 1
const KIND_STROKES = 2

/** Write a Fills structure. The caller has validated the fills (validateFills). */
export function writeFills(w: ByteWriter, fills: ReadonlyArray<Fill>): void {
    writeUv(w, fills.length)
    for (const fill of fills) {
        writeUv(w, fill.fieldIndex)
        if (fill.kind === "text") {
            w.u8(KIND_TEXT)
            writeStr(w, fill.value)
        } else {
            w.u8(KIND_STROKES)
            writeUv(w, fill.strokes.length)
            for (const stroke of fill.strokes) {
                writeUv(w, stroke.length)
                let px = 0
                let py = 0
                for (const [x, y] of stroke) {
                    writeSv(w, x - px)
                    writeSv(w, y - py)
                    px = x
                    py = y
                }
            }
        }
    }
}

export function encodeFillsBytes(fills: ReadonlyArray<Fill>): Uint8Array {
    const w = new ByteWriter(64)
    writeFills(w, fills)
    return w.toBytes()
}

/**
 * Parse a Fills structure consuming the whole reader. Structural limits that
 * bound memory (counts, point totals) are enforced while parsing; semantic
 * rules (assignee, type/kind, point ranges, required) are left to validateFills.
 *
 * @param fieldCount  FIELDS.n of the Doc (fills can never outnumber fields)
 */
export function readFills(r: ByteReader, fieldCount: number, path: string): Fill[] {
    const n = readUv(r, `${path}.n`)
    if (n > fieldCount) throw new DecodeFailure("FILL", `${path}.n`, "more fills than fields")
    const fills: Fill[] = []
    let totalPoints = 0
    for (let i = 0; i < n; i++) {
        const fpath = `${path}[${i}]`
        const fieldIndex = readUv(r, `${fpath}.fieldIndex`)
        const kind = r.u8(`${fpath}.kind`)
        if (kind === KIND_TEXT) {
            const value = readStr(r, `${fpath}.value`, 1, FILL_VALUE_MAX_CHARS)
            fills.push({ fieldIndex, kind: "text", value })
        } else if (kind === KIND_STROKES) {
            const nStrokes = readUv(r, `${fpath}.nStrokes`)
            if (nStrokes < 1 || nStrokes > STROKES_MAX)
                throw new DecodeFailure("FILL", `${fpath}.nStrokes`, `must be 1..${STROKES_MAX}`)
            const strokes: Stroke[] = []
            let fieldPoints = 0
            for (let s = 0; s < nStrokes; s++) {
                const spath = `${fpath}.strokes[${s}]`
                const nPoints = readUv(r, `${spath}.nPoints`)
                if (nPoints < STROKE_POINTS_MIN || nPoints > STROKE_POINTS_MAX) {
                    throw new DecodeFailure(
                        "FILL",
                        `${spath}.nPoints`,
                        `must be ${STROKE_POINTS_MIN}..${STROKE_POINTS_MAX}`,
                    )
                }
                fieldPoints += nPoints
                totalPoints += nPoints
                if (fieldPoints > FIELD_POINTS_MAX)
                    throw new DecodeFailure("FILL", spath, `more than ${FIELD_POINTS_MAX} points in one field`)
                if (totalPoints > FILLS_POINTS_MAX)
                    throw new DecodeFailure("FILL", spath, `more than ${FILLS_POINTS_MAX} points in one Fills`)
                const pts: Array<readonly [number, number]> = []
                let x = 0
                let y = 0
                for (let k = 0; k < nPoints; k++) {
                    x += readSv(r, `${spath}[${k}].dx`)
                    y += readSv(r, `${spath}[${k}].dy`)
                    pts.push([x, y])
                }
                strokes.push(pts)
            }
            fills.push({ fieldIndex, kind: "strokes", strokes })
        } else {
            throw new DecodeFailure("RANGE", `${fpath}.kind`, "fill kind must be 1 (text) or 2 (strokes)")
        }
    }
    r.expectEnd(path)
    return fills
}
