import type { Tone } from "#lib/components/ui/styles.js"
import type { ContractStatus } from "#lib/mock/data.js"

/* 契約の状態ごとの色。締結は緑、応答待ちは黄、反映待ちは K100、失敗と無効は赤、終わったものは灰 */
export const statusTone: Record<ContractStatus, Tone> = {
    PENDING: "warn",
    SUBMITTED: "info",
    EXECUTED: "ok",
    EXPIRED: "neutral",
    LATE_ACCEPT: "neutral",
    DECLINED: "neutral",
    CANCELLED: "neutral",
    INVALID_RESPONSE: "danger",
    INVALID: "danger",
    NOT_FOUND: "neutral",
    NOT_A_PARTY: "danger",
    NOT_A_CONTRACT: "danger",
    UNAVAILABLE: "warn",
    BAD_ID: "danger",
}
