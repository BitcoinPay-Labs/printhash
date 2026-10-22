import { describe, expect, it } from "vitest"

import { ANNOTATION_TYPE, type AnnotationLike, annotationsToRuns, CHECK_MARK, widgetFontSize } from "../src/annotations"
import type { FontMetrics } from "../src/font"
import type { Matrix } from "../src/geometry"

/** 1 em per character, so widths are easy to predict. */
const metrics: FontMetrics = {
    hasGlyphForCodePoint: () => true,
    widthOfTextAtSize: (text, size) => [...text].length * size,
}

const VP: Matrix = [1, 0, 0, -1, 0, 800]
const ctx = { page: 3, vpTransform: VP, pageHeight: 800, metrics }

const widget = (o: Partial<AnnotationLike>): AnnotationLike => ({
    annotationType: ANNOTATION_TYPE.WIDGET,
    subtype: "Widget",
    annotationFlags: 4,
    rect: [100, 600, 300, 624],
    hasAppearance: true,
    rotation: 0,
    ...o,
})

describe("widget font size", () => {
    it("uses the DA size or clamp(h × 0.6, 6, 12)", () => {
        expect(widgetFontSize({ defaultAppearanceData: { fontSize: 9 } }, 50)).toBe(9)
        expect(widgetFontSize({ defaultAppearanceData: { fontSize: 0 } }, 50)).toBe(12)
        expect(widgetFontSize({}, 15)).toBe(9)
        expect(widgetFontSize({}, 5)).toBe(6)
    })
})

describe("annotationsToRuns (SPEC §9.1 注釈)", () => {
    it("converts a single-line text field (left aligned, 2pt padding, centred baseline)", () => {
        const r = annotationsToRuns(
            [widget({ fieldType: "Tx", fieldValue: "山田太郎", defaultAppearanceData: { fontSize: 10 } })],
            ctx,
        )
        expect(r.runs).toEqual([
            {
                page: 3,
                x_q: 1020,
                y_q: 6090, // 600 + (24 − 10)/2 + 0.2·10
                size_qq: 40,
                width_q: 400,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "山田太郎",
            },
        ])
        expect(r.unconverted).toEqual([])
    })

    it("honours alignment and splits multi-line values from the top", () => {
        const center = annotationsToRuns(
            [widget({ fieldType: "Tx", fieldValue: "ab", textAlignment: 1, defaultAppearanceData: { fontSize: 10 } })],
            ctx,
        )
        expect(center.runs[0]?.x_q).toBe(1900) // 100 + (200 − 20)/2
        const right = annotationsToRuns(
            [widget({ fieldType: "Tx", fieldValue: "ab", textAlignment: 2, defaultAppearanceData: { fontSize: 10 } })],
            ctx,
        )
        expect(right.runs[0]?.x_q).toBe(2780) // 300 − 2 − 20
        const multi = annotationsToRuns(
            [
                widget({
                    fieldType: "Tx",
                    fieldValue: "一行目\r\n二行目\n\n",
                    multiLine: true,
                    rect: [100, 500, 300, 600],
                    defaultAppearanceData: { fontSize: 10 },
                }),
            ],
            ctx,
        )
        expect(multi.runs.map((x) => [x.text, x.y_q])).toEqual([
            ["一行目", 5892], // 600 − 2 − 8.8
            ["二行目", 5772], // − 12
        ])
    })

    it("shows the display value of choice fields", () => {
        const r = annotationsToRuns(
            [
                widget({
                    fieldType: "Ch",
                    fieldValue: ["tokyo"],
                    options: [
                        { exportValue: "osaka", displayValue: "大阪" },
                        { exportValue: "tokyo", displayValue: "東京" },
                    ],
                }),
            ],
            ctx,
        )
        expect(r.runs.map((x) => x.text)).toEqual(["東京"])
    })

    it("draws ✓ for checked check boxes and radio buttons only", () => {
        const r = annotationsToRuns(
            [
                widget({
                    fieldType: "Btn",
                    checkBox: true,
                    fieldValue: "Yes",
                    exportValue: "Yes",
                    rect: [100, 500, 120, 520],
                }),
                widget({
                    fieldType: "Btn",
                    radioButton: true,
                    fieldValue: "B",
                    buttonValue: "B",
                    rect: [200, 500, 220, 520],
                }),
                widget({
                    fieldType: "Btn",
                    checkBox: true,
                    fieldValue: "Off",
                    exportValue: "Yes",
                    rect: [300, 500, 320, 520],
                }),
                widget({
                    fieldType: "Btn",
                    radioButton: true,
                    fieldValue: "A",
                    buttonValue: "B",
                    rect: [400, 500, 420, 520],
                }),
            ],
            ctx,
        )
        expect(r.runs.map((x) => [x.text, x.x_q, x.y_q, x.size_qq])).toEqual([
            [CHECK_MARK, 1040, 5064, 48],
            [CHECK_MARK, 2040, 5064, 48],
        ])
        expect(r.unconverted).toEqual([
            { page: 3, subtype: "Widget" },
            { page: 3, subtype: "Widget" },
        ])
    })

    it("lists displayed annotations that were not converted (W4) and ignores hidden ones", () => {
        const r = annotationsToRuns(
            [
                widget({ fieldType: "Tx", fieldValue: "回転", rotation: 90 }),
                widget({ fieldType: "Tx", fieldValue: "secret", password: true }),
                widget({ fieldType: "Tx", fieldValue: "", hasAppearance: false }),
                widget({ fieldType: "Tx", fieldValue: "隠し", hidden: true }),
                widget({ fieldType: "Tx", fieldValue: "非表示", annotationFlags: 0x20 }),
                { annotationType: 16, subtype: "Popup", hasAppearance: true, rect: [0, 0, 10, 10] },
                { annotationType: ANNOTATION_TYPE.LINK, subtype: "Link", hasAppearance: false, rect: [0, 0, 10, 10] },
                { annotationType: 3, subtype: "FreeText", hasAppearance: true, rect: [0, 0, 10, 10] },
            ],
            ctx,
        )
        expect(r.runs).toEqual([])
        expect(r.unconverted.map((a) => a.subtype)).toEqual(["Widget", "Widget", "FreeText"])
    })

    it("maps widget text through a rotated page viewport", () => {
        // /Rotate 90 on a 600×400 page.
        const r = annotationsToRuns(
            [
                widget({
                    fieldType: "Tx",
                    fieldValue: "あ",
                    rect: [100, 200, 200, 220],
                    defaultAppearanceData: { fontSize: 10 },
                }),
            ],
            {
                ...ctx,
                vpTransform: [0, 1, 1, 0, 0, 0],
                pageHeight: 600,
            },
        )
        // user (102, 207) → display (207, 600 − 102)
        expect(r.runs[0]).toMatchObject({ x_q: 2070, y_q: 4980, orientation: { kind: "quarter", k: 3 }, width_q: 100 })
    })

    it("sanitises forbidden characters in values", () => {
        const r = annotationsToRuns(
            [widget({ fieldType: "Tx", fieldValue: "A\u0007B\tC", defaultAppearanceData: { fontSize: 10 } })],
            ctx,
        )
        expect(r.runs[0]?.text).toBe("AB C")
    })
})
