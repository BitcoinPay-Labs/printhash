/*
 * 欄の記入の決まり（SPEC §3.9、§8.4、§9.2）。/new の発行者と /c の相手で共有する。
 * 文字と日付は §3.1 で整え、1〜200 文字、使えない文字なし、日付は実在する YYYY-MM-DD、最終の大きさで欄に収まること
 */
import {
    charCount,
    checkStr,
    FILL_VALUE_MAX_CHARS,
    FILLS_POINTS_MAX,
    type Field,
    FieldType,
    type Fill,
    isValidDateValue,
    type Party,
    type Stroke,
    sanitizeText,
} from "@printhash/bsc"
import { countPoints, validateStrokes } from "#lib/strokes.js"

export type TextFieldGeometry = Pick<Field, "x_q" | "y_q" | "w_q" | "h_q" | "fontSize_qq">

/* 最終の大きさで欄に収まるか。同梱のフォントの幅で測る */
export type TextFitFn = (field: TextFieldGeometry, value: string) => boolean

export type TextFillProblem = "EMPTY" | "TOO_LONG" | "FORBIDDEN" | "BAD_DATE" | "DOES_NOT_FIT" | "FIT_UNAVAILABLE"
export type StrokesFillProblem = "EMPTY" | "TOO_COMPLEX" | "OUT_OF_FIELD"

export function isTextField(type: FieldType): boolean {
    return type === FieldType.Text || type === FieldType.Date
}

export function normalizeTextInput(raw: string): string {
    return sanitizeText(raw)
}

export function textFillValue(raw: string): string {
    return sanitizeText(raw).trim()
}

/* fits が null はフォントがまだ無いこと。その間は受け付けない */
export function checkTextFill(
    field: Pick<Field, "type"> & TextFieldGeometry,
    raw: string,
    fits: TextFitFn | null,
): TextFillProblem | null {
    const value = textFillValue(raw)
    if (value === "") return "EMPTY"
    if (charCount(value) > FILL_VALUE_MAX_CHARS) return "TOO_LONG"
    if (checkStr(value, 1, FILL_VALUE_MAX_CHARS) !== null) return "FORBIDDEN"
    if (field.type === FieldType.Date && !isValidDateValue(value)) return "BAD_DATE"
    if (fits === null) return "FIT_UNAVAILABLE"
    if (!fits(field, value)) return "DOES_NOT_FIT"
    return null
}

export function checkStrokesFill(
    field: Pick<Field, "w_q" | "h_q">,
    strokes: ReadonlyArray<Stroke>,
): StrokesFillProblem | null {
    if (strokes.length === 0) return "EMPTY"
    const p = validateStrokes(strokes, field.w_q, field.h_q)
    if (p === null) return null
    return p === "point outside the field" || p === "non-integer point" ? "OUT_OF_FIELD" : "TOO_COMPLEX"
}

export function isAcceptableFill(field: Field, fill: Fill, fits: TextFitFn | null): boolean {
    if (isTextField(field.type)) return fill.kind === "text" && checkTextFill(field, fill.value, fits) === null
    return fill.kind === "strokes" && checkStrokesFill(field, fill.strokes) === null
}

/* 1 つの記入の集まりの点の合計（上限 131072、§3.9） */
export function totalFillPoints(fills: Iterable<Fill>): number {
    let n = 0
    for (const f of fills) if (f.kind === "strokes") n += countPoints(f.strokes)
    return n
}

export function exceedsFillsPointBudget(fills: Iterable<Fill>): boolean {
    return totalFillPoints(fills) > FILLS_POINTS_MAX
}

export function missingRequiredFields(
    fields: ReadonlyArray<Pick<Field, "assignee" | "required">>,
    filled: ReadonlySet<number>,
    party: Party,
): number[] {
    const out: number[] = []
    fields.forEach((f, i) => {
        if (f.assignee === party && f.required && !filled.has(i)) out.push(i)
    })
    return out
}

export function fieldsOf(fields: ReadonlyArray<Pick<Field, "assignee">>, party: Party): number[] {
    const out: number[] = []
    fields.forEach((f, i) => {
        if (f.assignee === party) out.push(i)
    })
    return out
}

/* 符号化は fieldIndex の昇順で重複なしを求める */
export function sortFills(fills: Iterable<Fill>): Fill[] {
    return [...fills].sort((a, b) => a.fieldIndex - b.fieldIndex)
}

/* 端末のタイムゾーンでの今日の YYYY-MM-DD。日付の欄の初期値 */
export function localDateValue(d: Date = new Date()): string {
    const y = String(d.getFullYear()).padStart(4, "0")
    const m = String(d.getMonth() + 1).padStart(2, "0")
    const day = String(d.getDate()).padStart(2, "0")
    return `${y}-${m}-${day}`
}
