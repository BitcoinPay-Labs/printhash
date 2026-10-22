import {
    type ChainErrorCode,
    type ContractStatus,
    type CounterpartyPubErrorCode,
    type CreateContractErrorCode,
    type OpenBscErrorCode,
    type PrivateKeyInputErrorCode,
    RELAY_ERROR_CODES,
    type RespondErrorCode,
    type StatusReasonCode,
    type StatusWarningCode,
    type SubmitVerifyErrorCode,
} from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { CONTRACT_STATUSES } from "../../local-index.js"
import { messages } from "../messages.js"
import type { Messages } from "../types.js"

const en: Messages = messages.en
const ja: Messages = messages.ja

/* 型の全部の値を列挙する。抜けがあれば型検査で落ちる */
function codes<T extends string>(all: Record<T, true>): T[] {
    return Object.keys(all) as T[]
}

const STATUS = codes<ContractStatus>({
    BAD_ID: true,
    NOT_FOUND: true,
    UNAVAILABLE: true,
    NOT_A_CONTRACT: true,
    NOT_A_PARTY: true,
    INVALID: true,
    PENDING: true,
    EXPIRED: true,
    SUBMITTED: true,
    EXECUTED: true,
    LATE_ACCEPT: true,
    DECLINED: true,
    CANCELLED: true,
    INVALID_RESPONSE: true,
})
const CHAIN_ERRORS = codes<Exclude<ChainErrorCode, (typeof RELAY_ERROR_CODES)[number]>>({
    NETWORK: true,
    TIMEOUT: true,
    SERVER_ERROR: true,
    HTTP_ERROR: true,
    BAD_RESPONSE: true,
})
const SUBMIT_VERIFY = codes<SubmitVerifyErrorCode>({
    BAD_BODY: true,
    BAD_RAW_TX: true,
    TXID_MISMATCH: true,
    BAD_TX_RULES: true,
    CLIENT_PART_CHANGED: true,
    BAD_SENT_TX: true,
})
const RESPOND = codes<RespondErrorCode>({
    BAD_TXID: true,
    TX1_MISMATCH: true,
    NOT_A_PARTY: true,
    WRONG_ROLE: true,
    MARKER_MISMATCH: true,
    ALREADY_SPENT: true,
    UNAVAILABLE: true,
    INVALID_RESPONSE: true,
    TOO_LARGE: true,
    TX_BUILD: true,
})
const CREATE = codes<CreateContractErrorCode>({
    RESERVATION_EXPIRED: true,
    INVALID_DOC: true,
    BAD_SIGNATURE: true,
    TOO_LARGE: true,
    TX_BUILD: true,
})
const KEY = codes<PrivateKeyInputErrorCode>({
    EMPTY: true,
    BAD_FORMAT: true,
    MAINNET_KEY: true,
    UNCOMPRESSED_WIF: true,
    OUT_OF_RANGE: true,
})
const PUB = codes<CounterpartyPubErrorCode>({
    EMPTY: true,
    ADDRESS: true,
    WIF: true,
    NOT_COMPRESSED_PUBKEY: true,
    SELF: true,
})
const OPEN_BSC = codes<OpenBscErrorCode>({
    DECODE: true,
    TX1_PAYLOAD: true,
    PAYLOAD_C: true,
    CONTRACT_MISMATCH: true,
    TX2_PAYLOAD: true,
    PAYLOAD_R: true,
    RESPONSE_MISMATCH: true,
    INVALID: true,
})
const WARNINGS = codes<StatusWarningCode>({
    LOCAL_TX1_IGNORED: true,
    LOCAL_TX2_IGNORED: true,
    TX_STATUS_UNAVAILABLE: true,
    PROOF_UNAVAILABLE: true,
    INCLUSION_FAILED: true,
    EXPIRY_BY_DEVICE_TIME: true,
    SPENT_VIN_MISMATCH: true,
    WOC_FALLBACK: true,
})
const REASONS = codes<StatusReasonCode>({
    BAD_ID: true,
    TX1_NOT_FOUND: true,
    TX1_FETCH: true,
    TX1_MALFORMED: true,
    TX1_SHAPE: true,
    PAYLOAD_C: true,
    ANCHOR_MISMATCH: true,
    NOT_IN_META: true,
    MARKER_MISMATCH: true,
    SPENT_QUERY: true,
    TX2_FETCH: true,
    TX2_NOT_SPENDING: true,
    TX2_MALFORMED: true,
    TX2_MULTIPLE_MARKER_INPUTS: true,
    TX2_NO_DATA_OUTPUT: true,
    PAYLOAD_R: true,
})

/* 構造だけを比べる。オブジェクトはキー、配列は長さ、関数は引数の数 */
function shape(v: unknown): unknown {
    if (typeof v === "function") return `fn/${v.length}`
    if (Array.isArray(v)) return v.map(shape)
    if (typeof v === "object" && v !== null) {
        return Object.fromEntries(
            Object.keys(v)
                .sort()
                .map((k) => [k, shape((v as Record<string, unknown>)[k])]),
        )
    }
    return typeof v
}

function strings(v: unknown, out: string[] = []): string[] {
    if (typeof v === "string") out.push(v)
    else if (typeof v === "function") {
        const f = v as (...a: unknown[]) => unknown
        for (const args of [["X", "Y", "Z", "W"], [3, 4, 5], [["X", "Y"]]]) {
            try {
                const r = f(...args)
                if (typeof r === "string") out.push(r)
            } catch {
                // 引数の形が合わない関数は飛ばす
            }
        }
    } else if (Array.isArray(v)) for (const x of v) strings(x, out)
    else if (typeof v === "object" && v !== null) for (const x of Object.values(v)) strings(x, out)
    return out
}

function nonEmpty(v: unknown): void {
    expect(typeof v).toBe("string")
    expect((v as string).length).toBeGreaterThan(0)
}

describe("messages", () => {
    it("en と ja は同じ構造（関数は両方で同じ引数の数）", () => {
        expect(shape(ja)).toEqual(shape(en))
    })

    it("§6 の状態をすべて持つ", () => {
        expect([...STATUS].sort()).toEqual([...CONTRACT_STATUSES].sort())
        for (const d of [en, ja]) {
            for (const s of STATUS) {
                nonEmpty(d.status.labels[s])
                nonEmpty(d.status.descriptions[s])
            }
            for (const c of WARNINGS) nonEmpty(d.status.warnings[c])
            for (const c of REASONS) nonEmpty(d.status.reasons[c])
        }
    })

    it("チェーン、送信の照合、応答、作成、鍵、公開鍵、.bsc のエラーコードをすべて持つ (SPEC §8.6)", () => {
        for (const d of [en, ja]) {
            for (const c of [...RELAY_ERROR_CODES, ...CHAIN_ERRORS]) nonEmpty(d.chainErrors[c])
            for (const c of SUBMIT_VERIFY) nonEmpty(d.submitVerify[c])
            for (const c of RESPOND) nonEmpty(d.respondErrors[c])
            for (const c of CREATE) nonEmpty(d.createErrors[c])
            for (const c of KEY) nonEmpty(d.keyErrors[c])
            for (const c of PUB) nonEmpty(d.pubErrors[c])
            for (const c of OPEN_BSC) nonEmpty(d.bsc.errors[c])
        }
    })

    it("関数の文言は引数を埋め込む", () => {
        expect(ja.status.inclusion.CONFIRMED_2SRC(7)).toBe("ブロック 7 に記録（リレー＋WhatsOnChain で確認）")
        expect(ja.status.inclusion.RELAY_ONLY(7)).toBe("ブロック 7（リレー報告のみ・未確認）")
        expect(ja.contractPage.original.match("a.pdf")).toContain("a.pdf")
        expect(en.contractPage.original.mismatch("a.pdf")).toContain("a.pdf")
    })

    it("SPEC の規範の日本語の文言", () => {
        expect(ja.relay.unreachable).toBe("リレーに接続できません")
        expect(ja.keyGate.tabLogin).toBe("秘密鍵でログイン")
        expect(ja.keyGate.tabCreate).toBe("秘密鍵を作成")
        expect(ja.keyPanel.addressLabel).toBe("あなたのアドレス（公開鍵）")
        expect(ja.keyErrors.MAINNET_KEY).toContain("メインネットの鍵は使えません")
        expect(ja.keyErrors.BAD_FORMAT).toContain("形式が不正です")
        expect(ja.pubErrors.NOT_COMPRESSED_PUBKEY).toBe("圧縮公開鍵（02/03 で始まる 66 桁）を入力してください")
        expect(ja.signaturePad.tooComplex).toBe("署名が複雑すぎます。書き直してください")
        expect(ja.fill.strokesProblems.TOO_COMPLEX).toBe("署名が複雑すぎます。書き直してください")
        expect(ja.status.inclusion.FAILED).toBe("ブロック記録を検証できません")
        expect(ja.status.labels.SUBMITTED).toBe("送信済み・ネットワーク反映待ち")
        expect(ja.status.labels.BAD_ID).toBe("契約アドレスの形式が不正です")
        expect(ja.bsc.notConfirmed).toBe("オンチェーン未確認")
        expect(ja.contractPage.original.notChecked).toBe("元 PDF 未照合（発行者申告）")
        expect(ja.contractPage.actions.accept).toBe("同意して署名")
        expect(ja.contractPage.actions.decline).toBe("辞退")
        expect(ja.contractPage.actions.cancel).toBe("取り下げ")
        expect(ja.newContract.review.send).toBe("署名して送信")
        expect(en.newContract.review.send).toBe("Sign and send")
        expect(en.contractPage.confirm.body).toContain("cannot be withdrawn")
        expect(ja.contractPage.confirm.body).toContain("撤回できません")
        expect(Object.keys(en.newContract.review.actionHints).sort()).toEqual([
            "CONFLICT",
            "REBUILD",
            "RESEND_SAME_BYTES",
            "RETRY_LATER",
            "STOP",
        ])
    })

    it("無い機能をうたわない (SPEC §8.1, §7.3)", () => {
        const all = [...strings(en), ...strings(ja)].join("\n")
        for (const banned of [
            "SPV",
            "立会人",
            "マルチテナント",
            "multi-tenant",
            "PAdES",
            "TSA",
            "監査ログ",
            "audit log",
            "witness",
            "タイムスタンプ",
        ]) {
            expect(all).not.toContain(banned)
        }
        // 法的効力が無いことを両方の言語で示す
        expect(strings(en.home).join(" ")).toContain("no legal effect")
        expect(strings(ja.home).join(" ")).toContain("法的効力はありません")
    })
})
