// 本物の暗号で契約を作るテストとスモークで使う、小さな Doc（双方に required の署名欄）

import { type DocDraft, FieldType, type Fill, Locale, Party, type PubKey33 } from "@printhash/bsc"

const A4 = { w_q: 5953, h_q: 8419 } as const

export function sampleDraft(issuerPub: PubKey33, counterpartyPub: PubKey33, nowSec: number): DocDraft {
    return {
        version: 1,
        meta: {
            title: "PrintHash relay smoke",
            createdAt: nowSec,
            issuerPub,
            counterpartyPub,
            issuerName: "Issuer",
            counterpartyName: "Counterparty",
            expiresAt: nowSec + 3600,
            locale: Locale.En,
            renderProfile: 1,
        },
        source: { pdfSha256: new Uint8Array(32), pdfSize: 1, fileName: "smoke.pdf" },
        pages: [A4],
        text: [
            {
                page: 1,
                x_q: 720,
                y_q: 7800,
                size_qq: 64,
                width_q: 3000,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "Relay smoke contract",
            },
        ],
        graphics: [],
        fields: [
            {
                type: FieldType.Signature,
                assignee: Party.Issuer,
                page: 1,
                x_q: 800,
                y_q: 1000,
                w_q: 1200,
                h_q: 400,
                fontSize_qq: 0,
                required: true,
                label: "Issuer",
            },
            {
                type: FieldType.Signature,
                assignee: Party.Counterparty,
                page: 1,
                x_q: 3200,
                y_q: 1000,
                w_q: 1200,
                h_q: 400,
                fontSize_qq: 0,
                required: true,
                label: "Counterparty",
            },
        ],
        fills: [
            {
                fieldIndex: 0,
                kind: "strokes",
                strokes: [
                    [
                        [10, 20],
                        [300, 150],
                    ],
                ],
            },
        ],
    }
}

export const counterpartyFills: Fill[] = [
    {
        fieldIndex: 1,
        kind: "strokes",
        strokes: [
            [
                [0, 0],
                [50, 60],
            ],
        ],
    },
]
