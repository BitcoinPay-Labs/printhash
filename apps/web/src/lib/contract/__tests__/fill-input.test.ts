import { FILLS_POINTS_MAX, type Field, FieldType, type Fill, Party } from "@printhash/bsc"
import { layoutTextFill, openFontMetrics, verifyFontBytes } from "@printhash/pdf"
import { beforeAll, describe, expect, it } from "vitest"

import {
    checkStrokesFill,
    checkTextFill,
    exceedsFillsPointBudget,
    fieldsOf,
    isAcceptableFill,
    localDateValue,
    missingRequiredFields,
    normalizeTextInput,
    sortFills,
    type TextFitFn,
    textFillValue,
    totalFillPoints,
} from "../fill-input.js"
import { fontBytes } from "./fixtures.js"

const textField: Field = {
    type: FieldType.Text,
    assignee: Party.Counterparty,
    page: 1,
    x_q: 100,
    y_q: 100,
    w_q: 600,
    h_q: 120,
    fontSize_qq: 0,
    required: true,
    label: "氏名",
}
const dateField: Field = { ...textField, type: FieldType.Date, label: "日付" }
const sigField: Field = { ...textField, type: FieldType.Signature, w_q: 1000, h_q: 400 }

let fits: TextFitFn

beforeAll(async () => {
    const font = await verifyFontBytes(fontBytes())
    const m = openFontMetrics(font)
    fits = (field, value) => layoutTextFill((s, size) => m.widthOfTextAtSize(s, size), field, value).fits
})

describe("text / date fills (SPEC §3.9, §9.2)", () => {
    it("sanitises input and trims the stored value", () => {
        expect(normalizeTextInput("a\tb c‮d")).toBe("a b cd")
        expect(textFillValue("  山田 太郎 ")).toBe("山田 太郎")
    })

    it("accepts values that fit at the final size, rejects the rest", () => {
        expect(checkTextFill(textField, "山田 太郎", fits)).toBeNull()
        expect(checkTextFill(textField, "   ", fits)).toBe("EMPTY")
        expect(checkTextFill(textField, "x".repeat(201), fits)).toBe("TOO_LONG")
        // 幅 60 pt の欄。長い文は最小の 6 pt でも入らない
        expect(checkTextFill(textField, "とても長い氏名".repeat(6), fits)).toBe("DOES_NOT_FIT")
        // 文字の大きさを決めた欄は縮めない
        expect(checkTextFill({ ...textField, fontSize_qq: 160 }, "山田 太郎 様", fits)).toBe("DOES_NOT_FIT")
    })

    it("cannot accept a value before the font metrics are loaded", () => {
        expect(checkTextFill(textField, "山田", null)).toBe("FIT_UNAVAILABLE")
        expect(checkTextFill(textField, "", null)).toBe("EMPTY")
    })

    it("requires an existing YYYY-MM-DD date for date fields", () => {
        expect(checkTextFill(dateField, "2026-10-11", fits)).toBeNull()
        expect(checkTextFill(dateField, "2026-02-30", fits)).toBe("BAD_DATE")
        expect(checkTextFill(dateField, "2026/10/11", fits)).toBe("BAD_DATE")
        expect(localDateValue(new Date(2026, 0, 5))).toBe("2026-01-05")
    })
})

describe("stroke fills (SPEC §3.9, §8.4)", () => {
    it("needs at least one stroke inside the field", () => {
        expect(checkStrokesFill(sigField, [])).toBe("EMPTY")
        expect(
            checkStrokesFill(sigField, [
                [
                    [0, 0],
                    [1000, 400],
                ],
            ]),
        ).toBeNull()
        expect(
            checkStrokesFill(sigField, [
                [
                    [0, 0],
                    [1001, 0],
                ],
            ]),
        ).toBe("OUT_OF_FIELD")
        expect(checkStrokesFill(sigField, [[[0, 0]]])).toBe("TOO_COMPLEX")
    })

    it("checks the kind against the field type", () => {
        const strokes: Fill = {
            fieldIndex: 0,
            kind: "strokes",
            strokes: [
                [
                    [1, 1],
                    [2, 2],
                ],
            ],
        }
        const text: Fill = { fieldIndex: 0, kind: "text", value: "abc" }
        expect(isAcceptableFill(sigField, strokes, fits)).toBe(true)
        expect(isAcceptableFill(sigField, text, fits)).toBe(false)
        expect(isAcceptableFill(textField, text, fits)).toBe(true)
        expect(isAcceptableFill(textField, strokes, fits)).toBe(false)
    })

    it("counts points against the 131072 budget of one Fills", () => {
        const stroke = Array.from({ length: 2048 }, (_, i) => [i % 100, 1] as const)
        const fill: Fill = { fieldIndex: 0, kind: "strokes", strokes: Array.from({ length: 64 }, () => stroke) }
        expect(totalFillPoints([fill])).toBe(FILLS_POINTS_MAX)
        expect(exceedsFillsPointBudget([fill])).toBe(false)
        expect(
            exceedsFillsPointBudget([
                fill,
                {
                    fieldIndex: 1,
                    kind: "strokes",
                    strokes: [
                        [
                            [0, 0],
                            [1, 1],
                        ],
                    ],
                },
            ]),
        ).toBe(true)
    })
})

describe("required fields", () => {
    const fields: Field[] = [
        { ...sigField, assignee: Party.Issuer },
        { ...sigField, assignee: Party.Counterparty },
        { ...textField, assignee: Party.Counterparty, required: false },
        { ...dateField, assignee: Party.Counterparty },
    ]

    it("lists the filler’s missing required fields", () => {
        expect(missingRequiredFields(fields, new Set(), Party.Counterparty)).toEqual([1, 3])
        expect(missingRequiredFields(fields, new Set([1, 3]), Party.Counterparty)).toEqual([])
        expect(missingRequiredFields(fields, new Set(), Party.Issuer)).toEqual([0])
        expect(fieldsOf(fields, Party.Counterparty)).toEqual([1, 2, 3])
    })

    it("sorts fills by field index", () => {
        const a: Fill = { fieldIndex: 3, kind: "text", value: "2026-01-01" }
        const b: Fill = {
            fieldIndex: 1,
            kind: "strokes",
            strokes: [
                [
                    [0, 0],
                    [1, 1],
                ],
            ],
        }
        expect(sortFills([a, b]).map((f) => f.fieldIndex)).toEqual([1, 3])
    })
})
