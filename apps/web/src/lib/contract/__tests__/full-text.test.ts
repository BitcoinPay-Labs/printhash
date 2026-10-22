import { type Field, FieldType, Party, type TextRun } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { fullTextFields, fullTextPages, pageLines } from "../full-text.js"

function run(page: number, x: number, y: number, text: string, width = text.length * 50, size = 40): TextRun {
    return {
        page,
        x_q: x,
        y_q: y,
        size_qq: size,
        width_q: width,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text,
    }
}

describe("pageLines", () => {
    it("orders top-to-bottom, then left-to-right, joining runs on one baseline", () => {
        const lines = pageLines([
            run(1, 100, 500, "second line"),
            run(1, 600, 1000, "world"),
            run(1, 100, 1000, "Hello", 250),
            run(1, 100, 1003, ""),
        ])
        expect(lines[0]?.startsWith("Hello")).toBe(true)
        expect(lines[0]).toContain("world")
        expect(lines[1]).toBe("second line")
    })

    it("adds a space only for visible gaps", () => {
        // 40 qq なら em は 100 q。25 q 以下の隙間は空白なしでつなぐ
        expect(pageLines([run(1, 0, 0, "契約", 200), run(1, 210, 0, "書", 100)])).toEqual(["契約書"])
        expect(pageLines([run(1, 0, 0, "Hello", 250), run(1, 300, 0, "world", 250)])).toEqual(["Hello world"])
    })

    it("separates rotated / vertical runs with spaces", () => {
        const v: TextRun = { ...run(1, 0, 0, "縦"), orientation: { kind: "vertical" } }
        expect(pageLines([run(1, 500, 0, "a"), v])).toEqual(["縦 a"])
    })
})

describe("fullTextPages / fullTextFields", () => {
    it("includes empty pages and the values of both parties", () => {
        const pages = fullTextPages({
            pages: [
                { w_q: 1000, h_q: 1000 },
                { w_q: 1000, h_q: 1000 },
            ],
            text: [run(2, 10, 10, "p2")],
        })
        expect(pages).toEqual([
            { page: 1, lines: [] },
            { page: 2, lines: ["p2"] },
        ])

        const field = (assignee: Party, type: FieldType, label: string): Field => ({
            type,
            assignee,
            page: 1,
            x_q: 0,
            y_q: 0,
            w_q: 100,
            h_q: 100,
            fontSize_qq: 0,
            required: true,
            label,
        })
        const fields = fullTextFields(
            {
                fields: [
                    field(Party.Issuer, FieldType.Text, "Name"),
                    field(Party.Counterparty, FieldType.Signature, "Sign"),
                    field(Party.Counterparty, FieldType.Date, ""),
                ],
                fills: [{ fieldIndex: 0, kind: "text", value: "Alice" }],
            },
            [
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
            ],
        )
        expect(fields.map((f) => f.value)).toEqual([
            { kind: "text", value: "Alice" },
            { kind: "strokes", strokes: 1 },
            null,
        ])
        expect(fields[2]?.label).toBe("")
    })
})
