// A ContractPlain-like RenderInput with fake signatures (tests only).

import {
    type ContractPlain,
    type Doc,
    FieldType,
    GraphicKind,
    Locale,
    Party,
    type RenderInput,
    type RenderMode,
    type Response,
    ResponseType,
    TEXT_RUNS_MAX,
    type TextRun,
} from "@printhash/bsc"

const bytes = (n: number, seed: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff)

const hexBytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) as string[], (b) => parseInt(b, 16))

/** Valid compressed points: G and 2G of secp256k1. */
export const ISSUER_PUB = hexBytes("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
export const COUNTERPARTY_PUB = hexBytes("02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5")

/** Fake DER-looking signature bytes (render does not verify signatures). */
export const FAKE_SIG_I = Uint8Array.from([0x30, 0x44, 0x02, 0x20, ...bytes(32, 3), 0x02, 0x20, ...bytes(32, 5)])
export const FAKE_SIG_R = Uint8Array.from([0x30, 0x45, 0x02, 0x21, 0x00, ...bytes(32, 9), 0x02, 0x20, ...bytes(32, 13)])

export const TXID1 = "a1".repeat(32)
export const TXID2 = "b2".repeat(32)

export const PAGE = { w_q: 5953, h_q: 8419 } as const

export function sampleDoc(overrides: Partial<Doc> = {}): Doc {
    return {
        version: 1,
        meta: {
            title: "業務委託契約書",
            createdAt: 1_760_000_000,
            issuerPub: ISSUER_PUB,
            counterpartyPub: COUNTERPARTY_PUB,
            issuerName: "株式会社テスト",
            counterpartyName: "山田 太郎",
            expiresAt: 1_760_600_000,
            locale: Locale.Ja,
            renderProfile: 1,
            anchor: { txid: bytes(32, 21), vout: 3 },
        },
        source: { pdfSha256: bytes(32, 42), pdfSize: 123_456, fileName: "契約書.pdf" },
        pages: [PAGE, { w_q: 4000, h_q: 3000 }],
        text: [
            {
                page: 1,
                x_q: 720,
                y_q: 7800,
                size_qq: 72,
                width_q: 1260,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: true,
                text: "業務委託契約書",
            },
            // Width larger than natural: character spacing (Tc) path.
            {
                page: 1,
                x_q: 720,
                y_q: 7400,
                size_qq: 42,
                width_q: 1200,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "第1条（目的）",
            },
            // Width smaller than natural: horizontal squeeze (Tz) path.
            {
                page: 1,
                x_q: 720,
                y_q: 7000,
                size_qq: 42,
                width_q: 600,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "本契約は甲乙間の業務委託に関する",
            },
            {
                page: 1,
                x_q: 720,
                y_q: 6600,
                size_qq: 40,
                width_q: 400,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "Hello",
            },
            {
                page: 1,
                x_q: 3000,
                y_q: 3000,
                size_qq: 48,
                width_q: 600,
                orientation: { kind: "angle", angle_dd: 450 },
                boldGuess: false,
                text: "斜めの文字",
            },
            {
                page: 1,
                x_q: 5500,
                y_q: 8000,
                size_qq: 48,
                width_q: 360,
                orientation: { kind: "vertical" },
                boldGuess: false,
                text: "縦書き",
            },
            {
                page: 2,
                x_q: 2000,
                y_q: 2500,
                size_qq: 48,
                width_q: 480,
                orientation: { kind: "quarter", k: 3 },
                boldGuess: false,
                text: "回転した行",
            },
        ],
        graphics: [
            { page: 1, kind: GraphicKind.Line, x1_q: 720, y1_q: 6400, x2_q: 5233, y2_q: 6400, strokeW_q: 10 },
            { page: 1, kind: GraphicKind.StrokedRect, x1_q: 720, y1_q: 4000, x2_q: 2720, y2_q: 5000, strokeW_q: 20 },
            { page: 1, kind: GraphicKind.FilledRect, x1_q: 3000, y1_q: 4000, x2_q: 4000, y2_q: 4500, gray: 128 },
        ],
        fields: [
            {
                type: FieldType.Signature,
                assignee: Party.Issuer,
                page: 1,
                x_q: 720,
                y_q: 1000,
                w_q: 1500,
                h_q: 600,
                fontSize_qq: 0,
                required: true,
                label: "発行者署名",
            },
            {
                type: FieldType.Text,
                assignee: Party.Issuer,
                page: 1,
                x_q: 720,
                y_q: 2000,
                w_q: 2000,
                h_q: 300,
                fontSize_qq: 0,
                required: true,
                label: "氏名",
            },
            {
                type: FieldType.Signature,
                assignee: Party.Counterparty,
                page: 1,
                x_q: 3000,
                y_q: 1000,
                w_q: 1500,
                h_q: 600,
                fontSize_qq: 0,
                required: true,
                label: "相手署名",
            },
            {
                type: FieldType.Date,
                assignee: Party.Counterparty,
                page: 1,
                x_q: 3000,
                y_q: 2000,
                w_q: 1500,
                h_q: 300,
                fontSize_qq: 40,
                required: true,
                label: "日付",
            },
            {
                type: FieldType.Stamp,
                assignee: Party.Counterparty,
                page: 2,
                x_q: 1000,
                y_q: 1000,
                w_q: 600,
                h_q: 600,
                fontSize_qq: 0,
                required: false,
                label: "印",
            },
        ],
        fills: [
            {
                fieldIndex: 0,
                kind: "strokes",
                strokes: [
                    [
                        [0, 0],
                        [300, 400],
                        [700, 100],
                        [1500, 600],
                    ],
                    [
                        [800, 300],
                        [800, 300],
                    ],
                ],
            },
            { fieldIndex: 1, kind: "text", value: "株式会社テスト 代表 佐藤" },
        ],
        ...overrides,
    }
}

export function sampleContract(doc: Doc = sampleDoc()): ContractPlain {
    return { doc, docBytes: new TextEncoder().encode(`fake-doc:${doc.meta.title}`), sigI: FAKE_SIG_I }
}

export function sampleResponse(type: ResponseType = ResponseType.Accept): Response {
    return {
        version: 1,
        type,
        contractTxid: new Uint8Array(32).fill(0xa1),
        d: new Uint8Array(32),
        signedAt: 1_760_100_000,
        fills:
            type === ResponseType.Accept
                ? [
                      {
                          fieldIndex: 2,
                          kind: "strokes",
                          strokes: [
                              [
                                  [100, 100],
                                  [1400, 500],
                              ],
                          ],
                      },
                      { fieldIndex: 3, kind: "text", value: "2026-10-11" },
                      {
                          fieldIndex: 4,
                          kind: "strokes",
                          strokes: [
                              [
                                  [100, 100],
                                  [500, 500],
                                  [100, 500],
                              ],
                          ],
                      },
                  ]
                : [],
        reason: type === ResponseType.Accept ? "" : "条件が合わないため",
        signerPub: type === ResponseType.Cancel ? ISSUER_PUB : COUNTERPARTY_PUB,
        sigR: FAKE_SIG_R,
    }
}

export function sampleInput(mode: RenderMode, opts: { doc?: Doc; response?: Response | null } = {}): RenderInput {
    const response = opts.response === undefined ? sampleResponse() : opts.response
    return {
        contract: sampleContract(opts.doc),
        response,
        txid1: TXID1,
        txid2: response ? TXID2 : null,
        h2: response ? 1_234_567 : null,
        inclusion2: response ? "CONFIRMED_2SRC" : null,
        mode,
    }
}

/**
 * PDF-1: TEXT of the spec-valid "freeze" Doc — TEXT_RUNS_MAX runs of 30 ASCII
 * characters at 4pt, all on page 1 and inside the A4 page.
 */
export function maxRunsText(text = "abcdefghijklmnopqrstuvwxyz0123", count: number = TEXT_RUNS_MAX): TextRun[] {
    const out: TextRun[] = []
    for (let i = 0; i < count; i += 1) {
        out.push({
            page: 1,
            x_q: 100,
            y_q: 100 + (i % 700) * 10,
            size_qq: 16,
            width_q: 300,
            orientation: { kind: "quarter", k: 0 },
            boldGuess: false,
            text,
        })
    }
    return out
}
