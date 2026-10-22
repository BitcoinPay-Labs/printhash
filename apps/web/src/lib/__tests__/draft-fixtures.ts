// 共有のテスト用の契約から作る、/new の完成した下書き（テスト専用）

import { FieldType, Locale, Party, type Stroke, toHex } from "@printhash/bsc"

import { COUNTERPARTY, ISSUER, testDoc } from "#lib/contract/__tests__/fixtures.js"

import { type Draft, type DraftField, type DraftPdf, EMPTY_DRAFT } from "../new/draft.js"

export { COUNTERPARTY, ISSUER }

export function draftPdf(over: Partial<DraftPdf> = {}): DraftPdf {
    const d = testDoc()
    return {
        bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        fileName: "業務委託契約書.pdf",
        pages: d.pages,
        text: d.text,
        graphics: d.graphics,
        source: d.source,
        quality: { ok: true, charCount: 13, undrawableCount: 0, errors: [], warnings: [] },
        ...over,
    }
}

export const ISSUER_SIG: DraftField = {
    id: "f-issuer",
    type: FieldType.Signature,
    assignee: Party.Issuer,
    page: 1,
    rect: { xPct: 10, yPct: 80, widthPct: 25, heightPct: 6 },
    required: true,
    label: "発行者署名",
    fontSize_qq: 0,
}

export const COUNTERPARTY_SIG: DraftField = {
    id: "f-counterparty",
    type: FieldType.Signature,
    assignee: Party.Counterparty,
    page: 1,
    rect: { xPct: 55, yPct: 80, widthPct: 25, heightPct: 6 },
    required: true,
    label: "相手署名",
    fontSize_qq: 0,
}

export const STROKES: Stroke[] = [
    [
        [0, 0],
        [200, 100],
        [400, 50],
    ],
]

export function completeDraft(over: Partial<Draft> = {}): Draft {
    return {
        ...EMPTY_DRAFT,
        pdf: draftPdf(),
        title: "業務委託契約書",
        counterpartyInput: toHex(COUNTERPARTY.pub33),
        issuerName: "発行者",
        counterpartyName: "相手",
        expiry: { kind: "none" },
        locale: Locale.Ja,
        fields: [ISSUER_SIG, COUNTERPARTY_SIG],
        fills: { [ISSUER_SIG.id]: { kind: "strokes", strokes: STROKES } },
        ...over,
    }
}
