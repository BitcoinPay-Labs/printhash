// @printhash/bsc で作る本物の署名済みのテスト用の契約（テスト専用）

import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import {
    buildContractPlain,
    type ContractPlain,
    type Doc,
    FieldType,
    Locale,
    outpointFromTxidHex,
    Party,
    parsePrivateKeyInput,
} from "@printhash/bsc"

const here = dirname(fileURLToPath(import.meta.url))
// 同梱フォントは @printhash/pdf の assets にある
const FONT_DIR = resolve(here, "..", "..", "..", "..", "..", "..", "packages", "pdf", "assets", "fonts")

export function fontBytes(): Uint8Array {
    return new Uint8Array(readFileSync(join(FONT_DIR, "NotoSansJP-Regular.ttf")))
}

function key(hex: string) {
    const r = parsePrivateKeyInput(hex)
    if (!r.ok) throw new Error("bad test key")
    return r.value
}

export const ISSUER = key("11".repeat(32))
export const COUNTERPARTY = key("22".repeat(32))
export const ANCHOR_TXID = "c0".repeat(32)

export function testDoc(): Doc {
    const anchor = outpointFromTxidHex(ANCHOR_TXID, 0)
    if (anchor === null) throw new Error("bad anchor")
    return {
        version: 1,
        meta: {
            title: "業務委託契約書",
            createdAt: 1_760_000_000,
            issuerPub: ISSUER.pub33,
            counterpartyPub: COUNTERPARTY.pub33,
            issuerName: "発行者",
            counterpartyName: "相手",
            expiresAt: 0,
            locale: Locale.Ja,
            renderProfile: 1,
            anchor,
        },
        source: { pdfSha256: new Uint8Array(32).fill(7), pdfSize: 1234, fileName: "contract.pdf" },
        pages: [{ w_q: 5953, h_q: 8419 }],
        text: [
            {
                page: 1,
                x_q: 720,
                y_q: 7800,
                size_qq: 72,
                width_q: 1260,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "業務委託契約書",
            },
            {
                page: 1,
                x_q: 720,
                y_q: 7400,
                size_qq: 42,
                width_q: 1500,
                orientation: { kind: "quarter", k: 0 },
                boldGuess: false,
                text: "第1条（目的）",
            },
        ],
        graphics: [],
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
        ],
        fills: [
            {
                fieldIndex: 0,
                kind: "strokes",
                strokes: [
                    [
                        [0, 0],
                        [700, 300],
                        [1400, 100],
                    ],
                ],
            },
        ],
    }
}

export function testContract(): ContractPlain {
    const r = buildContractPlain(testDoc(), ISSUER.priv)
    if (!r.ok) throw new Error(`buildContractPlain failed: ${r.error.rule} ${r.error.path} ${r.error.message}`)
    return r.value.contract
}
