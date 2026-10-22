// Quality report of SPEC §9.1 (UI rule — not stored in the Doc).

import type { GraphicKind, TextRun } from "@printhash/bsc"

import type { UnconvertedAnnotation } from "./annotations"
import { codePointLabel, isQualityWhitespace } from "./chars"
import type { FontMetrics } from "./font"

/** Element removed by the extractor (visibility constraint §3.13, range rules, mirrored text, dark fills under text). */
export type DroppedItem =
    | {
          readonly kind: "text"
          readonly page: number
          /** outOfPage = §3.13-4 box; size = outside 4..400pt; invalid = other §3.13 rule. */
          readonly reason: "outOfPage" | "size" | "mirrored" | "degenerate" | "invalid"
          /** Excerpt of the dropped text (≤ 40 scalar values). */
          readonly text: string
      }
    | {
          readonly kind: "graphic"
          readonly page: number
          /**
           * outOfPage / invalid = §3.13-5 rules; darkUnderText = a dark filled rect
           * under TEXT, which §9.2 would render black on dark (unreadable).
           */
          readonly reason: "outOfPage" | "invalid" | "darkUnderText"
          readonly graphicKind: GraphicKind
      }

export interface CodePointCount {
    /** `U+XXXX`. */
    readonly codePoint: string
    readonly count: number
}

export interface PageCodePoints {
    readonly page: number
    readonly codePoints: ReadonlyArray<CodePointCount>
}

export type QualityError =
    /** No characters at all (scanned image or outlined text). */
    | { readonly code: "E1" }
    /** Undrawable characters ≥ 50 % of all characters. */
    | { readonly code: "E2"; readonly undrawable: number; readonly chars: number }
    /** Pure XFA form. */
    | { readonly code: "XFA" }

export type QualityWarning =
    /** Pages without characters. */
    | { readonly code: "W1"; readonly pages: ReadonlyArray<number> }
    /** Pages with image painting operators. */
    | { readonly code: "W2"; readonly pages: ReadonlyArray<number> }
    /** Characters the bundled font cannot draw. */
    | {
          readonly code: "W3"
          readonly pages: ReadonlyArray<number>
          readonly total: number
          /** Distinct code points, ascending. */
          readonly codePoints: ReadonlyArray<string>
          readonly byPage: ReadonlyArray<PageCodePoints>
      }
    /** Displayed annotations that were not converted to TEXT. */
    | {
          readonly code: "W4"
          readonly pages: ReadonlyArray<number>
          readonly annotations: ReadonlyArray<UnconvertedAnnotation>
      }
    /** Elements dropped by the visibility / range rules (SPEC §9.1 "警告一覧に出す"). */
    | { readonly code: "DROPPED"; readonly pages: ReadonlyArray<number>; readonly items: ReadonlyArray<DroppedItem> }
    /** More than 20 000 graphics: the GRAPHICS section was omitted entirely. */
    | { readonly code: "GRAPHICS_LIMIT"; readonly count: number }
    /** More than 256 distinct sizes: rare sizes were mapped to the nearest kept size. */
    | { readonly code: "SIZES_SNAPPED"; readonly runs: number }

export type QualityCode = QualityError["code"] | QualityWarning["code"]

export interface QualityReport {
    /** True when there is no error (warnings still require user confirmation in the UI). */
    readonly ok: boolean
    /** Characters (non-whitespace code points) in the extracted TEXT. */
    readonly charCount: number
    readonly undrawableCount: number
    readonly errors: ReadonlyArray<QualityError>
    readonly warnings: ReadonlyArray<QualityWarning>
}

/** Default UI messages (ja text is normative where SPEC §9.1 gives it). */
export const QUALITY_MESSAGES: Readonly<Record<QualityCode, { readonly ja: string; readonly en: string }>> = {
    E1: {
        ja: "この PDF には文字情報がありません（スキャン画像またはアウトライン化された文字）",
        en: "This PDF contains no text information (scanned image or outlined text).",
    },
    E2: {
        ja: "文字コード情報が欠けているため変換できません",
        en: "The PDF cannot be converted because character code information is missing.",
    },
    XFA: {
        ja: "XFA フォームの PDF は変換できません",
        en: "XFA form PDFs cannot be converted.",
    },
    W1: { ja: "文字のないページがあります", en: "Some pages contain no text." },
    W2: {
        ja: "画像・ロゴ・印影は収録されず、署名対象になりません",
        en: "Images, logos and seal impressions are not included and are not part of what is signed.",
    },
    W3: {
        ja: "同梱フォントで表示できない文字があります",
        en: "Some characters cannot be displayed with the bundled font.",
    },
    W4: {
        ja: "テキスト化されなかった注釈があります（オンチェーン版に含まれません）",
        en: "Some annotations were not converted to text (they are not part of the on-chain version).",
    },
    DROPPED: {
        ja: "ページ外・範囲外の要素や、文字を読めなくする暗い塗りを除外しました",
        en: "Elements outside the page or out of range, and dark fills that would make text unreadable, were removed.",
    },
    GRAPHICS_LIMIT: {
        ja: "罫線・図形が多すぎるため、罫線・図形をすべて省略しました",
        en: "Too many lines and shapes: all lines and shapes were omitted.",
    },
    SIZES_SNAPPED: {
        ja: "文字サイズの種類が多すぎるため、一部の文字サイズを近い値にまとめました",
        en: "Too many distinct font sizes: some sizes were mapped to the nearest kept size.",
    },
}

export interface QualityInput {
    readonly pageCount: number
    readonly runs: ReadonlyArray<TextRun>
    readonly imagePages: ReadonlyArray<number>
    readonly unconverted: ReadonlyArray<UnconvertedAnnotation>
    readonly dropped: ReadonlyArray<DroppedItem>
    readonly isPureXfa: boolean
    readonly graphicsOmitted: number | null
    readonly snappedRuns: number
    readonly metrics: FontMetrics
}

const uniqSorted = (xs: Iterable<number>): number[] => [...new Set(xs)].sort((a, b) => a - b)

export function computeQuality(input: QualityInput): QualityReport {
    const charsPerPage = new Array<number>(input.pageCount + 1).fill(0)
    const undrawable = new Map<number, Map<number, number>>() // page → cp → count
    let charCount = 0
    let undrawableCount = 0
    for (const run of input.runs) {
        for (const ch of run.text) {
            const cp = ch.codePointAt(0) as number
            if (isQualityWhitespace(cp)) continue
            charCount += 1
            charsPerPage[run.page] = (charsPerPage[run.page] ?? 0) + 1
            if (!input.metrics.hasGlyphForCodePoint(cp)) {
                undrawableCount += 1
                let m = undrawable.get(run.page)
                if (!m) {
                    m = new Map()
                    undrawable.set(run.page, m)
                }
                m.set(cp, (m.get(cp) ?? 0) + 1)
            }
        }
    }

    const errors: QualityError[] = []
    if (input.isPureXfa) errors.push({ code: "XFA" })
    if (charCount === 0) errors.push({ code: "E1" })
    else if (undrawableCount * 2 >= charCount)
        errors.push({ code: "E2", undrawable: undrawableCount, chars: charCount })

    const warnings: QualityWarning[] = []
    const emptyPages: number[] = []
    for (let p = 1; p <= input.pageCount; p += 1) if ((charsPerPage[p] ?? 0) === 0) emptyPages.push(p)
    if (emptyPages.length > 0) warnings.push({ code: "W1", pages: emptyPages })
    if (input.imagePages.length > 0) warnings.push({ code: "W2", pages: uniqSorted(input.imagePages) })
    if (undrawableCount > 0) {
        const pages = uniqSorted(undrawable.keys())
        const all = new Set<number>()
        const byPage: PageCodePoints[] = pages.map((page) => {
            const m = undrawable.get(page) as Map<number, number>
            const cps = [...m.keys()].sort((a, b) => a - b)
            for (const cp of cps) all.add(cp)
            return {
                page,
                codePoints: cps.map((cp) => ({ codePoint: codePointLabel(cp), count: m.get(cp) as number })),
            }
        })
        warnings.push({
            code: "W3",
            pages,
            total: undrawableCount,
            codePoints: [...all].sort((a, b) => a - b).map(codePointLabel),
            byPage,
        })
    }
    if (input.unconverted.length > 0) {
        warnings.push({
            code: "W4",
            pages: uniqSorted(input.unconverted.map((a) => a.page)),
            annotations: input.unconverted,
        })
    }
    if (input.dropped.length > 0) {
        warnings.push({ code: "DROPPED", pages: uniqSorted(input.dropped.map((d) => d.page)), items: input.dropped })
    }
    if (input.graphicsOmitted !== null) warnings.push({ code: "GRAPHICS_LIMIT", count: input.graphicsOmitted })
    if (input.snappedRuns > 0) warnings.push({ code: "SIZES_SNAPPED", runs: input.snappedRuns })

    return { ok: errors.length === 0, charCount, undrawableCount, errors, warnings }
}
