// Shared fixtures for @besign/bsc tests (deterministic keys and a feature-rich Doc).

import type { PrivateKey } from "@bsv/sdk"
import {
    asciiBytes,
    ByteWriter,
    type Doc,
    type Field,
    FieldType,
    type Fill,
    type Graphic,
    GraphicKind,
    Locale,
    Party,
    privateKeyFromBytes,
    publicKeyOf,
    sha256,
    type TextRun,
    writeUv,
} from "../src/index"

export function seededPriv(label: string): PrivateKey {
    const p = privateKeyFromBytes(sha256(asciiBytes(label)))
    if (p === null) throw new Error("seed out of range")
    return p
}

export const issuerPriv = seededPriv("besign-test-issuer")
export const counterpartyPriv = seededPriv("besign-test-counterparty")
export const outsiderPriv = seededPriv("besign-test-outsider")
export const issuerPub = publicKeyOf(issuerPriv)
export const counterpartyPub = publicKeyOf(counterpartyPriv)
export const outsiderPub = publicKeyOf(outsiderPriv)

export const A4 = { w_q: 5953, h_q: 8419 } as const

export const sampleRuns: TextRun[] = [
    {
        page: 1,
        x_q: 720,
        y_q: 7800,
        size_qq: 64,
        width_q: 3000,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: true,
        text: "業務委託契約書",
    },
    {
        page: 1,
        x_q: 720,
        y_q: 7400,
        size_qq: 42,
        width_q: 4200,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text: "Article 1 — scope 😀 ﻿bom",
    },
    {
        page: 1,
        x_q: 5600,
        y_q: 1000,
        size_qq: 42,
        width_q: 2000,
        orientation: { kind: "quarter", k: 1 },
        boldGuess: false,
        text: "rotated 90",
    },
    {
        page: 1,
        x_q: 3000,
        y_q: 3000,
        size_qq: 48,
        width_q: 900,
        orientation: { kind: "quarter", k: 2 },
        boldGuess: false,
        text: "upside down",
    },
    {
        page: 1,
        x_q: 300,
        y_q: 2500,
        size_qq: 48,
        width_q: 900,
        orientation: { kind: "quarter", k: 3 },
        boldGuess: false,
        text: "k3",
    },
    {
        page: 1,
        x_q: 1000,
        y_q: 1000,
        size_qq: 40,
        width_q: 1000,
        orientation: { kind: "angle", angle_dd: 450 },
        boldGuess: false,
        text: "斜め45°",
    },
    {
        page: 1,
        x_q: 5000,
        y_q: 7000,
        size_qq: 48,
        width_q: 1500,
        orientation: { kind: "vertical" },
        boldGuess: true,
        text: "縦書き",
    },
    {
        page: 2,
        x_q: 720,
        y_q: 7800,
        size_qq: 42,
        width_q: 2500,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text: "第2条（報酬）",
    },
    {
        page: 2,
        x_q: 700,
        y_q: 7500,
        size_qq: 42,
        width_q: 2600,
        orientation: { kind: "quarter", k: 0 },
        boldGuess: false,
        text: "negative dx",
    },
]

export const sampleGraphics: Graphic[] = [
    { page: 1, kind: GraphicKind.Line, x1_q: 720, y1_q: 7700, x2_q: 5200, y2_q: 7700, strokeW_q: 5 },
    {
        page: 1,
        kind: GraphicKind.StrokedRect,
        x1_q: 700,
        y1_q: 600,
        x2_q: 5250,
        y2_q: 7900,
        strokeW_q: 10,
    },
    {
        page: 2,
        kind: GraphicKind.FilledRect,
        x1_q: 700,
        y1_q: 7300,
        x2_q: 5250,
        y2_q: 7350,
        gray: 200,
    },
    { page: 2, kind: GraphicKind.Line, x1_q: 5000, y1_q: 100, x2_q: 100, y2_q: 120, strokeW_q: 1 },
]

export const sampleFields: Field[] = [
    {
        type: FieldType.Signature,
        assignee: Party.Issuer,
        page: 2,
        x_q: 800,
        y_q: 1000,
        w_q: 1200,
        h_q: 400,
        fontSize_qq: 0,
        required: true,
        label: "甲 署名",
    },
    {
        type: FieldType.Text,
        assignee: Party.Issuer,
        page: 2,
        x_q: 800,
        y_q: 1500,
        w_q: 2000,
        h_q: 200,
        fontSize_qq: 40,
        required: false,
        label: "Company",
    },
    {
        type: FieldType.Date,
        assignee: Party.Issuer,
        page: 2,
        x_q: 800,
        y_q: 1800,
        w_q: 1000,
        h_q: 200,
        fontSize_qq: 0,
        required: true,
        label: "日付",
    },
    {
        type: FieldType.Signature,
        assignee: Party.Counterparty,
        page: 2,
        x_q: 3200,
        y_q: 1000,
        w_q: 1200,
        h_q: 400,
        fontSize_qq: 0,
        required: true,
        label: "乙 署名",
    },
    {
        type: FieldType.Stamp,
        assignee: Party.Counterparty,
        page: 2,
        x_q: 4500,
        y_q: 1000,
        w_q: 400,
        h_q: 400,
        fontSize_qq: 0,
        required: false,
        label: "",
    },
    {
        type: FieldType.Text,
        assignee: Party.Counterparty,
        page: 1,
        x_q: 3200,
        y_q: 1500,
        w_q: 2000,
        h_q: 200,
        fontSize_qq: 0,
        required: false,
        label: "Name",
    },
]

export const sampleIssuerFills: Fill[] = [
    {
        fieldIndex: 0,
        kind: "strokes",
        strokes: [
            [
                [10, 20],
                [100, 200],
                [300, 150],
                [1200, 400],
            ],
            [
                [600, 0],
                [600, 0],
            ],
        ],
    },
    { fieldIndex: 1, kind: "text", value: "株式会社テスト" },
    { fieldIndex: 2, kind: "text", value: "2024-02-29" },
]

export const sampleCounterpartyFills: Fill[] = [
    {
        fieldIndex: 3,
        kind: "strokes",
        strokes: [
            [
                [0, 0],
                [50, 60],
                [40, 10],
            ],
        ],
    },
    { fieldIndex: 5, kind: "text", value: "Taro" },
]

export function sampleDoc(overrides: Partial<Doc> = {}): Doc {
    return {
        version: 1,
        meta: {
            title: "テスト契約 / Test contract",
            createdAt: 1_760_000_000,
            issuerPub,
            counterpartyPub,
            issuerName: "発行者株式会社",
            counterpartyName: "Counterparty Inc.",
            expiresAt: 1_790_000_000,
            locale: Locale.Ja,
            renderProfile: 1,
            anchor: { txid: sha256(asciiBytes("anchor-txid")), vout: 3 },
        },
        source: { pdfSha256: sha256(asciiBytes("pdf")), pdfSize: 123_456, fileName: "contract.pdf" },
        pages: [A4, A4],
        text: sampleRuns,
        graphics: sampleGraphics,
        fields: sampleFields,
        fills: sampleIssuerFills,
        ...overrides,
    }
}

export function minimalDoc(overrides: Partial<Doc> = {}): Doc {
    return sampleDoc({ text: [], graphics: [], fields: [], fills: [], pages: [A4], ...overrides })
}

// ---------------------------------------------------------------------------
// Raw section manipulation for strict-decoder tests.

export interface RawSection {
    tag: number
    body: Uint8Array
}

export function splitSections(doc: Uint8Array): { version: number; sections: RawSection[] } {
    let pos = 1
    const sections: RawSection[] = []
    while (pos < doc.length) {
        const tag = doc[pos++]!
        let len = 0
        let mul = 1
        for (;;) {
            const b = doc[pos++]!
            len += (b & 0x7f) * mul
            mul *= 128
            if (b < 128) break
        }
        sections.push({ tag, body: doc.slice(pos, pos + len) })
        pos += len
    }
    return { version: doc[0]!, sections }
}

export function joinSections(version: number, sections: RawSection[]): Uint8Array {
    const w = new ByteWriter()
    w.u8(version)
    for (const s of sections) {
        w.u8(s.tag)
        writeUv(w, s.body.length)
        w.bytes(s.body)
    }
    return w.toBytes()
}

export function replaceSection(doc: Uint8Array, tag: number, body: Uint8Array): Uint8Array {
    const { version, sections } = splitSections(doc)
    const out = sections.map((s) => (s.tag === tag ? { tag, body } : s))
    if (!out.some((s) => s.tag === tag)) {
        out.push({ tag, body })
        out.sort((a, b) => a.tag - b.tag)
    }
    return joinSections(version, out)
}

export function sectionBody(doc: Uint8Array, tag: number): Uint8Array {
    const s = splitSections(doc).sections.find((x) => x.tag === tag)
    if (s === undefined) throw new Error(`no section ${tag}`)
    return s.body
}

export function bytesOf(...parts: Array<number | Uint8Array | number[]>): Uint8Array {
    const w = new ByteWriter()
    for (const p of parts) {
        if (typeof p === "number") w.u8(p)
        else w.bytes(p instanceof Uint8Array ? p : Uint8Array.from(p))
    }
    return w.toBytes()
}

export function uv(n: number): Uint8Array {
    const w = new ByteWriter()
    writeUv(w, n)
    return w.toBytes()
}

export function hexToBytes(hex: string): Uint8Array {
    const clean = hex.replace(/\s+/g, "")
    const out = new Uint8Array(clean.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    return out
}
