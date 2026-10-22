/* 「全文」の表示の材料（SPEC §8.2、§8.3）。ページと位置の順の本文と、欄ごとのラベルと記入値 */
import { type Doc, type FieldType, type Fill, Party, type TextRun } from "@printhash/bsc"

export interface FullTextPage {
    readonly page: number
    /* 見た目の行。上から順 */
    readonly lines: ReadonlyArray<string>
}

export type FullTextValue =
    | { readonly kind: "text"; readonly value: string }
    | { readonly kind: "strokes"; readonly strokes: number }
    | null

export interface FullTextField {
    readonly index: number
    readonly page: number
    readonly type: FieldType
    readonly assignee: Party
    readonly required: boolean
    readonly label: string
    readonly value: FullTextValue
}

/* 文字の大きさの q（size_qq × 5/2、§3.13 規則 4） */
function emQ(r: TextRun): number {
    return (r.size_qq * 5) / 2
}

/*
 * 1 ページの文字列を行にまとめる。原点の y が半角幅（em の半分）以内なら同じ行にし、
 * 前の文字列との隙間が em の 1/4 を超えたら空白を挟む
 */
export function pageLines(runs: ReadonlyArray<TextRun>): string[] {
    const sorted = runs
        .map((r, i) => ({ r, i }))
        .sort((a, b) => b.r.y_q - a.r.y_q || a.r.x_q - b.r.x_q || a.i - b.i)
        .map((x) => x.r)
    const lines: TextRun[][] = []
    for (const r of sorted) {
        const line = lines[lines.length - 1]
        const anchor = line?.[0]
        if (line && anchor && Math.abs(anchor.y_q - r.y_q) <= Math.max(emQ(anchor), emQ(r)) / 2) line.push(r)
        else lines.push([r])
    }
    return lines.map((line) => {
        const ordered = line.slice().sort((a, b) => a.x_q - b.x_q)
        let out = ""
        let prevEnd: number | null = null
        for (const r of ordered) {
            const horizontal = r.orientation.kind === "quarter" && r.orientation.k === 0
            if (out !== "" && (!horizontal || prevEnd === null || r.x_q - prevEnd > emQ(r) / 4)) out += " "
            out += r.text
            prevEnd = horizontal ? r.x_q + r.width_q : null
        }
        return out
    })
}

export function fullTextPages(doc: Pick<Doc, "pages" | "text">): FullTextPage[] {
    const byPage: TextRun[][] = doc.pages.map(() => [])
    for (const r of doc.text) byPage[r.page - 1]?.push(r)
    return byPage.map((runs, i) => ({ page: i + 1, lines: pageLines(runs) }))
}

function fillValue(fill: Fill | undefined): FullTextValue {
    if (fill === undefined) return null
    return fill.kind === "text"
        ? { kind: "text", value: fill.value }
        : { kind: "strokes", strokes: fill.strokes.length }
}

export function fullTextFields(
    doc: Pick<Doc, "fields" | "fills">,
    counterpartyFills: ReadonlyArray<Fill> = [],
): FullTextField[] {
    const issuer = new Map(doc.fills.map((f) => [f.fieldIndex, f] as const))
    const counter = new Map(counterpartyFills.map((f) => [f.fieldIndex, f] as const))
    return doc.fields.map((f, index) => ({
        index,
        page: f.page,
        type: f.type,
        assignee: f.assignee,
        required: f.required,
        label: f.label,
        value: fillValue(f.assignee === Party.Issuer ? issuer.get(index) : counter.get(index)),
    }))
}
