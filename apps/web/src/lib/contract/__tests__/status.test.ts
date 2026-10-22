import { type ContractStatus, Party } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { messages } from "#lib/i18n/messages.js"
import type { Messages } from "#lib/i18n/types.js"
import { CONTRACT_STATUSES } from "#lib/local-index.js"

import {
    type ActionInput,
    chainErrorText,
    contractActions,
    inclusionText,
    isTerminalStatus,
    RESPOND_CUTOFF_SECONDS,
    roleLabel,
    statusHeadline,
    statusReasonText,
} from "../status.js"

const ja: Messages = messages.ja
const en: Messages = messages.en

const tx2 = (
    confirmations: number | null,
    inclusion: "CONFIRMED_2SRC" | "RELAY_ONLY" | "FAILED" | "MOCK" | null = null,
) => ({
    confirmations,
    finality: "unconfirmed" as const,
    inclusion,
})

describe("isTerminalStatus", () => {
    it("covers every status", () => {
        expect(CONTRACT_STATUSES.filter(isTerminalStatus).sort()).toEqual(
            ["CANCELLED", "DECLINED", "EXECUTED", "INVALID_RESPONSE", "LATE_ACCEPT"].sort(),
        )
    })
})

describe("statusHeadline (SPEC §6 step 6 wording)", () => {
    it("shows executed / declined / cancelled as decided without waiting for a block", () => {
        expect(statusHeadline(ja, { status: "EXECUTED", provisional: true, tx2: tx2(0) })).toBe("締結")
        expect(statusHeadline(ja, { status: "EXECUTED", provisional: true, tx2: tx2(1, "RELAY_ONLY") })).toBe("締結")
        expect(statusHeadline(ja, { status: "DECLINED", provisional: false, tx2: tx2(3, "CONFIRMED_2SRC") })).toBe(
            "辞退",
        )
        expect(statusHeadline(ja, { status: "CANCELLED", provisional: true, tx2: tx2(0) })).toBe("取り下げ")
        // 記録の確認の失敗（とモックのネットワーク）だけを書き添える
        expect(statusHeadline(en, { status: "EXECUTED", provisional: true, tx2: tx2(1, "MOCK") })).toBe(
            "Executed (mock network)",
        )
        expect(statusHeadline(ja, { status: "EXECUTED", provisional: true, tx2: tx2(2, "FAILED") })).toMatch(
            /^締結（.+）$/,
        )
    })

    it("keeps finality qualifiers for a late accept", () => {
        expect(statusHeadline(ja, { status: "LATE_ACCEPT", provisional: true, expiryBasis: "device", tx2: null })).toBe(
            "期限後の同意（未締結）（暫定・未承認・端末時刻で判定）",
        )
    })

    it("leaves non-terminal states unqualified", () => {
        expect(statusHeadline(ja, { status: "SUBMITTED", provisional: true })).toBe("送信済み・ネットワーク反映待ち")
        expect(statusHeadline(ja, { status: "PENDING", provisional: false })).toBe("応答待ち")
    })
})

describe('inclusionText (SPEC §7.3 wording, never "SPV")', () => {
    it("uses the normative Japanese strings", () => {
        expect(inclusionText(ja, { inclusion: "CONFIRMED_2SRC", height: 1762100, confirmations: 3 })).toBe(
            "ブロック 1762100 に記録（リレー＋WhatsOnChain で確認）",
        )
        expect(inclusionText(ja, { inclusion: "RELAY_ONLY", height: 5, confirmations: 1 })).toBe(
            "ブロック 5（リレー報告のみ・未確認）",
        )
        expect(inclusionText(ja, { inclusion: "FAILED", height: null, confirmations: 1 })).toBe(
            "ブロック記録を検証できません",
        )
        expect(inclusionText(ja, null)).toBe(ja.status.inclusion.unknown)
        expect(inclusionText(ja, { inclusion: null, height: null, confirmations: 0 })).toBe(ja.status.inclusion.unknown)
    })
})

describe("chainErrorText / roleLabel", () => {
    it("maps codes (and the §7.1 verify detail) to text", () => {
        expect(chainErrorText(ja, { code: "CONFLICT" })).toBe(ja.chainErrors.CONFLICT)
        expect(chainErrorText(en, { code: "BAD_RESPONSE", detail: "TXID_MISMATCH" })).toContain(
            en.submitVerify.TXID_MISMATCH,
        )
        expect(roleLabel(ja, Party.Issuer)).toBe("発行者")
        expect(roleLabel(ja, Party.Counterparty)).toBe("相手")
        expect(roleLabel(ja, null)).toBe("—")
    })
})

describe("contractActions (SPEC §8.3 operation matrix)", () => {
    const NOW = 1_800_000_000
    const base = (status: ContractStatus, role: Party | null, over: Partial<ActionInput> = {}): ActionInput => ({
        status,
        role,
        now: NOW,
        expiresAt: 0,
        tx2Confirmations: null,
        docDecrypted: true,
        ...over,
    })

    it("PENDING: issuer can withdraw, counterparty can accept or decline", () => {
        const i = contractActions(base("PENDING", Party.Issuer))
        expect([i.cancel, i.accept, i.decline]).toEqual([true, false, false])
        const c = contractActions(base("PENDING", Party.Counterparty))
        expect([c.cancel, c.accept, c.decline, c.respondClosedByExpiry, c.expiryWarning]).toEqual([
            false,
            true,
            true,
            false,
            false,
        ])
        expect(c.autoRefresh).toBe(true)
        expect(c.pdf).toBe("normal")
        expect(c.bsc).toBe(true)
    })

    it("disables accept/decline from expiresAt − 600 and warns 10 minutes before that", () => {
        const exp = NOW + RESPOND_CUTOFF_SECONDS
        const closed = contractActions(base("PENDING", Party.Counterparty, { expiresAt: exp }))
        expect([closed.accept, closed.decline, closed.respondClosedByExpiry, closed.expiryWarning]).toEqual([
            false,
            false,
            true,
            true,
        ])
        const justBefore = contractActions(base("PENDING", Party.Counterparty, { expiresAt: exp + 1 }))
        expect([justBefore.accept, justBefore.respondClosedByExpiry, justBefore.expiryWarning]).toEqual([
            true,
            false,
            true,
        ])
        const early = contractActions(base("PENDING", Party.Counterparty, { expiresAt: exp + 601 }))
        expect([early.accept, early.expiryWarning]).toEqual([true, false])
        // 発行者はまだ取り下げられる
        expect(contractActions(base("PENDING", Party.Issuer, { expiresAt: exp })).cancel).toBe(true)
    })

    it("EXPIRED: issuer can withdraw, counterparty views only", () => {
        expect(contractActions(base("EXPIRED", Party.Issuer)).cancel).toBe(true)
        const c = contractActions(base("EXPIRED", Party.Counterparty))
        expect([c.cancel, c.accept, c.decline]).toEqual([false, false, false])
    })

    it("SUBMITTED and terminal states are view-only; refresh until Tx2 has 2 confirmations", () => {
        for (const s of ["SUBMITTED", "EXECUTED", "DECLINED", "CANCELLED", "LATE_ACCEPT"] as const) {
            for (const role of [Party.Issuer, Party.Counterparty]) {
                const a = contractActions(base(s, role, { tx2Confirmations: 1 }))
                expect([a.cancel, a.accept, a.decline]).toEqual([false, false, false])
                expect(a.autoRefresh).toBe(true)
            }
        }
        expect(contractActions(base("EXECUTED", Party.Issuer, { tx2Confirmations: 2 })).autoRefresh).toBe(false)
        // 端末の時刻で決めた結果は暫定なので確かめ続ける（§6 手順 5）
        expect(
            contractActions(base("EXECUTED", Party.Issuer, { tx2Confirmations: 7, expiryBasis: "device" })).autoRefresh,
        ).toBe(true)
        expect(
            contractActions(base("LATE_ACCEPT", Party.Counterparty, { tx2Confirmations: 7, expiryBasis: "device" }))
                .autoRefresh,
        ).toBe(true)
        expect(
            contractActions(base("LATE_ACCEPT", Party.Counterparty, { tx2Confirmations: 7, expiryBasis: "block" }))
                .autoRefresh,
        ).toBe(false)
    })

    it("UNAVAILABLE with an undetermined expiry has its own reason text", () => {
        const unknown = {
            status: "UNAVAILABLE" as const,
            expiryBasis: "unknown" as const,
            reason: { code: "TX2_FETCH" as const, message: "x" },
        }
        expect(statusReasonText(ja, unknown)).toBe(ja.status.expiryUndetermined)
        expect(statusReasonText(en, { ...unknown, expiryBasis: undefined })).toBe(en.status.reasons.TX2_FETCH)
        expect(statusReasonText(en, { status: "PENDING" })).toBeNull()
    })

    it("NOT_FOUND retries, UNAVAILABLE offers retry, NOT_A_PARTY offers another key", () => {
        const nf = contractActions(base("NOT_FOUND", null, { docDecrypted: false }))
        expect([nf.notFoundRetry, nf.retry, nf.pdf, nf.bsc]).toEqual([true, true, "none", false])
        expect(contractActions(base("UNAVAILABLE", null, { docDecrypted: false })).retry).toBe(true)
        const np = contractActions(base("NOT_A_PARTY", null, { docDecrypted: false }))
        expect([np.switchKey, np.pdf]).toEqual([true, "none"])
        expect(contractActions(base("BAD_ID", null, { docDecrypted: false })).pdf).toBe("none")
    })

    it("INVALID family: PDF only with the 未締結 watermark and only when decrypted", () => {
        for (const s of ["NOT_A_CONTRACT", "INVALID", "INVALID_RESPONSE"] as const) {
            expect(contractActions(base(s, Party.Issuer)).pdf).toBe("invalid-watermark")
            expect(contractActions(base(s, null, { docDecrypted: false })).pdf).toBe("none")
        }
    })
})
