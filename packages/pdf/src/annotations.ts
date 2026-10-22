// AcroForm widget values → TEXT runs (SPEC §9.1 「注釈」) and the W4 list of
// displayed annotations that were not converted.

import type { TextRun } from "@printhash/bsc"

import { sanitizeText } from "./chars"
import type { FontMetrics } from "./font"
import { type Matrix, mul, normDeg, orientationFromAngle, toQ, toQq } from "./geometry"

/** pdfjs AnnotationType values used here. */
export const ANNOTATION_TYPE = { LINK: 2, POPUP: 16, WIDGET: 20 } as const
/** pdfjs AnnotationFlag bits. */
const FLAG_HIDDEN = 0x02
const FLAG_NOVIEW = 0x20

/** Horizontal padding inside a widget (pt). */
export const WIDGET_PADDING_PT = 2
/** Check mark used for checked check boxes / radio buttons. */
export const CHECK_MARK = "✓"

/** The subset of pdfjs annotation data read by the converter. */
export interface AnnotationLike {
    readonly annotationType?: number
    readonly subtype?: string
    readonly annotationFlags?: number
    readonly rect?: ArrayLike<number>
    readonly hasAppearance?: boolean
    readonly fieldType?: string | null
    readonly fieldValue?: unknown
    readonly exportValue?: unknown
    readonly buttonValue?: unknown
    readonly checkBox?: boolean
    readonly radioButton?: boolean
    readonly pushButton?: boolean
    readonly rotation?: number
    readonly hidden?: boolean
    readonly password?: boolean
    readonly multiLine?: boolean
    readonly textAlignment?: number | null
    readonly defaultAppearanceData?: { readonly fontSize?: number } | null
    readonly options?: ReadonlyArray<{ readonly exportValue?: unknown; readonly displayValue?: unknown }>
}

export interface UnconvertedAnnotation {
    readonly page: number
    readonly subtype: string
}

export interface AnnotationRunsResult {
    readonly runs: TextRun[]
    readonly unconverted: UnconvertedAnnotation[]
}

export interface AnnotationContext {
    readonly page: number
    readonly vpTransform: Matrix
    readonly pageHeight: number
    readonly metrics: FontMetrics
}

function isHidden(a: AnnotationLike): boolean {
    const flags = a.annotationFlags ?? 0
    return a.hidden === true || (flags & FLAG_HIDDEN) !== 0 || (flags & FLAG_NOVIEW) !== 0
}

function lines(value: string): string[] {
    return value
        .split(/\r\n|\r|\n/)
        .map((l) => sanitizeText(l))
        .filter((l) => l.trim() !== "")
}

function textValueLines(a: AnnotationLike): string[] {
    if (a.fieldType === "Tx") {
        if (a.password === true) return []
        return typeof a.fieldValue === "string" ? lines(a.fieldValue) : []
    }
    if (a.fieldType === "Ch") {
        const raw = Array.isArray(a.fieldValue) ? a.fieldValue : typeof a.fieldValue === "string" ? [a.fieldValue] : []
        const out: string[] = []
        for (const v of raw) {
            if (typeof v !== "string") continue
            const opt = a.options?.find((o) => o.exportValue === v)
            const shown = typeof opt?.displayValue === "string" ? opt.displayValue : v
            out.push(...lines(shown))
        }
        return out
    }
    return []
}

function isChecked(a: AnnotationLike): boolean {
    if (a.fieldType !== "Btn" || a.pushButton === true) return false
    if (a.checkBox === true) return typeof a.exportValue === "string" && a.fieldValue === a.exportValue
    if (a.radioButton === true) return typeof a.buttonValue === "string" && a.fieldValue === a.buttonValue
    return false
}

function hasNonEmptyValue(a: AnnotationLike): boolean {
    if (a.fieldType === "Btn") return isChecked(a)
    return textValueLines(a).length > 0
}

/**
 * Font size for widget text: the DA size when positive, otherwise
 * clamp(height × 0.6, 6, 12) (SPEC §9.1).
 */
export function widgetFontSize(a: AnnotationLike, heightPt: number): number {
    const da = a.defaultAppearanceData?.fontSize
    if (typeof da === "number" && Number.isFinite(da) && da > 0) return da
    return Math.min(12, Math.max(6, heightPt * 0.6))
}

/**
 * Converts the widgets of one page. Text/choice values (non-empty, rotation 0)
 * become runs laid out inside the widget rectangle in user space (2pt side
 * padding, alignment from /Q, one run per line) and are then mapped to the
 * display frame like page text; checked buttons get a centred "✓".
 */
export function annotationsToRuns(
    annotations: ReadonlyArray<AnnotationLike>,
    ctx: AnnotationContext,
): AnnotationRunsResult {
    const runs: TextRun[] = []
    const unconverted: UnconvertedAnnotation[] = []
    const vpScale = Math.hypot(ctx.vpTransform[0], ctx.vpTransform[1])

    const emit = (text: string, ux: number, uy: number, size: number, advance: number) => {
        const M = mul(ctx.vpTransform, [size, 0, 0, size, ux, uy])
        const theta = normDeg((Math.atan2(-M[1], M[0]) * 180) / Math.PI)
        runs.push({
            page: ctx.page,
            x_q: toQ(M[4]),
            y_q: toQ(ctx.pageHeight - M[5]),
            size_qq: toQq(Math.hypot(M[2], M[3])),
            width_q: Math.max(0, toQ(advance * vpScale)),
            orientation: orientationFromAngle(theta),
            boldGuess: false,
            text,
        })
    }

    for (const a of annotations) {
        if (a.annotationType === ANNOTATION_TYPE.POPUP) continue
        if (isHidden(a)) continue
        const r = a.rect
        const rect =
            r && r.length >= 4
                ? {
                      x1: Math.min(r[0] as number, r[2] as number),
                      y1: Math.min(r[1] as number, r[3] as number),
                      x2: Math.max(r[0] as number, r[2] as number),
                      y2: Math.max(r[1] as number, r[3] as number),
                  }
                : null
        const isWidget = a.annotationType === ANNOTATION_TYPE.WIDGET
        const rotation = a.rotation ?? 0
        let converted = false

        if (isWidget && rect && rotation === 0 && rect.x2 > rect.x1 && rect.y2 > rect.y1) {
            const w = rect.x2 - rect.x1
            const h = rect.y2 - rect.y1
            if (a.fieldType === "Tx" || a.fieldType === "Ch") {
                const ls = textValueLines(a)
                if (ls.length > 0) {
                    const size = widgetFontSize(a, h)
                    const align = a.textAlignment ?? 0
                    const multi = ls.length > 1 || a.multiLine === true
                    const lineHeight = size * 1.2
                    ls.forEach((line, i) => {
                        const advance = ctx.metrics.widthOfTextAtSize(line, size)
                        let ux: number
                        if (align === 1) ux = rect.x1 + (w - advance) / 2
                        else if (align === 2) ux = rect.x2 - WIDGET_PADDING_PT - advance
                        else ux = rect.x1 + WIDGET_PADDING_PT
                        const uy = multi
                            ? rect.y2 - WIDGET_PADDING_PT - 0.88 * size - i * lineHeight
                            : rect.y1 + (h - size) / 2 + 0.2 * size
                        emit(line, ux, uy, size, advance)
                    })
                    converted = true
                }
            } else if (isChecked(a)) {
                const size = widgetFontSize(a, h)
                const advance = ctx.metrics.widthOfTextAtSize(CHECK_MARK, size)
                emit(CHECK_MARK, rect.x1 + (w - advance) / 2, rect.y1 + (h - size) / 2 + 0.2 * size, size, advance)
                converted = true
            }
        }

        if (!converted) {
            const displayed = a.hasAppearance === true || (isWidget && hasNonEmptyValue(a))
            if (displayed) unconverted.push({ page: ctx.page, subtype: a.subtype ?? "Unknown" })
        }
    }
    return { runs, unconverted }
}
