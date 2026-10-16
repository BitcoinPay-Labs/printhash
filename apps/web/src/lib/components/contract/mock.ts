/*
 * 契約ページ専用のモック。共有のモックを土台に、契約ページの状態ごとの見え方を組み立てる。
 * 値の形だけを本物に合わせ、検証やチェーンとの通信は行わない。
 */
import type { Messages } from "#lib/i18n.svelte.js"
import { type ContractStatus, contracts, type Role, type SheetField, sampleFields } from "#lib/mock/data.js"

export type RenderModeKey = keyof Messages["renderMode"]
export type WarningKey = keyof Messages["status"]["warnings"]
export type ReasonKey = keyof Messages["status"]["reasons"]
export type InclusionKind = "CONFIRMED_2SRC" | "RELAY_ONLY" | "FAILED" | "unknown"
export type ResponseType = "accept" | "decline" | "cancel"
export type ExpiryPhase = "open" | "soon" | "closed" | "past"
export type FailureCode = "BAD_ID" | "NOT_FOUND" | "NOT_A_CONTRACT" | "NOT_A_PARTY" | "UNAVAILABLE" | "INVALID"
export type DialogKind = "accept" | "decline" | "cancel"
export type NoticeKind = "sent" | "conflict" | "failed"

export const mockTxid = contracts[0]?.txid ?? "0".repeat(64)
export const mockResponseTxid = "e5a3c1f9d7b5a3e1c9f7d5b3a1e9c7f5d3b1a9e7c5f3d1b9a7e5c3f1d9b7a5e3"

export type Scenario = {
    role: Role
    status: ContractStatus
    confirmations: number
    expiry: ExpiryPhase
    response: { type: ResponseType; by: Role; signedAt: string; reason?: string } | null
    inclusion: InclusionKind
    block?: number
    warnings: WarningKey[]
    renderMode: RenderModeKey
    /* 相手の欄が記入済みとして描かれるか。同意の応答が記録された契約だけ true にする */
    filled: boolean
}

/* 契約ページに描く欄。共有の欄に、相手の日付欄を 1 つ足している */
export const contractFields: SheetField[] = [
    ...sampleFields,
    {
        id: "f6",
        kind: "date",
        assignee: "counterparty",
        label: "Date",
        page: 2,
        x: 0.56,
        y: 0.87,
        w: 0.2,
        h: 0.035,
        required: true,
    },
]

/* 記入済みの契約で欄に入る値 */
export const filledValues: Record<string, string> = {
    f2: "2026-10-16",
    f3: "120 Market Street, San Francisco",
    f6: "2026-10-17",
}

/* 全文ビューに出す本文のモック。本物では契約から取り出したテキストの行になる */
export const fullTextPages: string[][] = [
    [
        "Service Agreement",
        "This agreement is made between Northwind Studio Inc. (the Client) and Harbor & Pine Design (the Contractor).",
        "1. Scope",
        "The Client engages the Contractor to design and build the Client's website, and the Contractor accepts.",
        "2. Fees",
        "The fee is USD 8,000 excluding tax, payable by the end of the month following acceptance.",
        "3. Delivery",
        "The Contractor delivers the work to the Client by December 25, 2026.",
    ],
    [
        "4. Confidentiality",
        "Neither party discloses the other party's confidential information learned under this agreement.",
        "5. Other matters",
        "Matters not covered here are settled by good-faith discussion between the parties.",
        "Both parties sign this agreement electronically.",
    ],
]

const base: Scenario = {
    role: "counterparty",
    status: "PENDING",
    confirmations: 3,
    expiry: "open",
    response: null,
    inclusion: "unknown",
    warnings: [],
    renderMode: "PENDING",
    filled: false,
}

const accepted = { type: "accept" as const, by: "counterparty" as const, signedAt: "2026-10-17T10:12:00+09:00" }

export const scenarios = {
    "cp-pending": { ...base },
    "cp-soon": { ...base, expiry: "soon" },
    "cp-closed": { ...base, expiry: "closed" },
    "cp-submitted": {
        ...base,
        status: "SUBMITTED",
        confirmations: 0,
        response: accepted,
        renderMode: "SUBMITTED",
        filled: true,
    },
    "cp-executed-1conf": {
        ...base,
        status: "EXECUTED",
        confirmations: 1,
        response: accepted,
        inclusion: "RELAY_ONLY",
        block: 1_724_318,
        warnings: ["PROOF_UNAVAILABLE"],
        renderMode: "EXECUTED",
        filled: true,
    },
    "cp-executed-final": {
        ...base,
        status: "EXECUTED",
        confirmations: 12,
        response: accepted,
        inclusion: "CONFIRMED_2SRC",
        block: 1_724_318,
        renderMode: "EXECUTED",
        filled: true,
    },
    "cp-declined": {
        ...base,
        status: "DECLINED",
        confirmations: 8,
        response: {
            type: "decline",
            by: "counterparty",
            signedAt: "2026-10-17T09:30:00+09:00",
            reason: "I'd like to revisit the fee terms.",
        },
        inclusion: "CONFIRMED_2SRC",
        block: 1_724_301,
        renderMode: "DECLINED",
    },
    "cp-expired": { ...base, status: "EXPIRED", expiry: "past", renderMode: "EXPIRED" },
    "cp-late": {
        ...base,
        status: "LATE_ACCEPT",
        confirmations: 0,
        expiry: "past",
        response: { ...accepted, signedAt: "2026-11-01T03:10:00+09:00" },
        warnings: ["EXPIRY_BY_DEVICE_TIME", "WOC_FALLBACK"],
        renderMode: "LATE_ACCEPT",
    },
    "cp-invalid-response": {
        ...base,
        status: "INVALID_RESPONSE",
        confirmations: 4,
        response: { ...accepted },
        inclusion: "FAILED",
        warnings: ["LOCAL_TX2_IGNORED", "INCLUSION_FAILED"],
        renderMode: "INVALID",
    },
    "is-pending": { ...base, role: "issuer" },
    "is-expired": { ...base, role: "issuer", status: "EXPIRED", expiry: "past", renderMode: "EXPIRED" },
    "is-cancelled": {
        ...base,
        role: "issuer",
        status: "CANCELLED",
        confirmations: 5,
        response: {
            type: "cancel",
            by: "issuer",
            signedAt: "2026-10-18T15:00:00+09:00",
            reason: "Reissuing with revised terms.",
        },
        inclusion: "CONFIRMED_2SRC",
        block: 1_724_402,
        renderMode: "CANCELLED",
    },
    "is-executed": {
        ...base,
        role: "issuer",
        status: "EXECUTED",
        confirmations: 0,
        response: accepted,
        warnings: ["TX_STATUS_UNAVAILABLE"],
        renderMode: "EXECUTED_UNCONFIRMED",
        filled: true,
    },
} satisfies Record<string, Scenario>

export type ScenarioKey = keyof typeof scenarios

/* StatePicker で選べる状態の全体。契約の状態に、ダイアログや失敗の画面を重ねたもの */
export type Preset =
    | {
          kind: "contract"
          scenario: ScenarioKey
          dialog?: DialogKind
          sending?: boolean
          notice?: NoticeKind
          doc?: "ok" | "over-budget" | "load-failed"
          original?: "match" | "mismatch"
          refreshFailed?: boolean
      }
    | { kind: "loading"; propagating: boolean }
    | { kind: "failure"; code: FailureCode }
    | { kind: "open" }

export const presets = {
    ...(Object.fromEntries(Object.keys(scenarios).map((key) => [key, { kind: "contract", scenario: key }])) as Record<
        ScenarioKey,
        Preset
    >),
    "dlg-accept": { kind: "contract", scenario: "cp-pending", dialog: "accept" },
    "dlg-decline": { kind: "contract", scenario: "cp-pending", dialog: "decline" },
    "dlg-cancel": { kind: "contract", scenario: "is-pending", dialog: "cancel" },
    "dlg-sending": { kind: "contract", scenario: "cp-pending", dialog: "accept", sending: true },
    "dlg-sent": { kind: "contract", scenario: "cp-submitted", notice: "sent" },
    "dlg-conflict": { kind: "contract", scenario: "is-executed", notice: "conflict" },
    "dlg-failed": { kind: "contract", scenario: "cp-pending", notice: "failed" },
    loading: { kind: "loading", propagating: false },
    propagating: { kind: "loading", propagating: true },
    "refresh-failed": { kind: "contract", scenario: "cp-pending", refreshFailed: true },
    "f-bad-id": { kind: "failure", code: "BAD_ID" },
    "f-not-found": { kind: "failure", code: "NOT_FOUND" },
    "f-not-a-contract": { kind: "failure", code: "NOT_A_CONTRACT" },
    "f-not-a-party": { kind: "failure", code: "NOT_A_PARTY" },
    "f-unavailable": { kind: "failure", code: "UNAVAILABLE" },
    "f-invalid": { kind: "failure", code: "INVALID" },
    "over-budget": { kind: "contract", scenario: "cp-pending", doc: "over-budget" },
    "load-failed": { kind: "contract", scenario: "cp-pending", doc: "load-failed" },
    "orig-match": { kind: "contract", scenario: "cp-executed-final", original: "match" },
    "orig-mismatch": { kind: "contract", scenario: "cp-executed-final", original: "mismatch" },
    open: { kind: "open" },
} satisfies Record<string, Preset>

export type PresetKey = keyof typeof presets

/* StatePicker に並べる順とグループ。UI の確認用なので日本語に固定する */
export const pickerStates: { value: PresetKey; label: string; group: string }[] = [
    { value: "cp-pending", label: "応答待ち", group: "相手の視点" },
    { value: "cp-soon", label: "締め切り間近", group: "相手の視点" },
    { value: "cp-closed", label: "締め切り後", group: "相手の視点" },
    { value: "cp-submitted", label: "送信済み", group: "相手の視点" },
    { value: "cp-executed-1conf", label: "締結（未確定・1 承認）", group: "相手の視点" },
    { value: "cp-executed-final", label: "締結（確定）", group: "相手の視点" },
    { value: "cp-declined", label: "辞退した", group: "相手の視点" },
    { value: "cp-expired", label: "期限切れ", group: "相手の視点" },
    { value: "cp-late", label: "期限後の同意", group: "相手の視点" },
    { value: "cp-invalid-response", label: "無効な応答", group: "相手の視点" },
    { value: "is-pending", label: "応答待ち（取り下げ可）", group: "発行者の視点" },
    { value: "is-expired", label: "期限切れ（取り下げ可）", group: "発行者の視点" },
    { value: "is-cancelled", label: "取り下げた", group: "発行者の視点" },
    { value: "is-executed", label: "締結（ブロック記録待ち）", group: "発行者の視点" },
    { value: "dlg-accept", label: "同意の確認", group: "ダイアログ" },
    { value: "dlg-decline", label: "辞退の確認", group: "ダイアログ" },
    { value: "dlg-cancel", label: "取り下げの確認", group: "ダイアログ" },
    { value: "dlg-sending", label: "送信中", group: "ダイアログ" },
    { value: "dlg-sent", label: "送信後の通知", group: "ダイアログ" },
    { value: "dlg-conflict", label: "競合エラー", group: "ダイアログ" },
    { value: "dlg-failed", label: "送信の確認に失敗", group: "ダイアログ" },
    { value: "loading", label: "読み込み中", group: "読み込みと失敗" },
    { value: "propagating", label: "伝播待ち", group: "読み込みと失敗" },
    { value: "refresh-failed", label: "再確認に失敗", group: "読み込みと失敗" },
    { value: "f-bad-id", label: "BAD_ID", group: "読み込みと失敗" },
    { value: "f-not-found", label: "NOT_FOUND", group: "読み込みと失敗" },
    { value: "f-not-a-contract", label: "NOT_A_CONTRACT", group: "読み込みと失敗" },
    { value: "f-not-a-party", label: "NOT_A_PARTY", group: "読み込みと失敗" },
    { value: "f-unavailable", label: "UNAVAILABLE", group: "読み込みと失敗" },
    { value: "f-invalid", label: "INVALID", group: "読み込みと失敗" },
    { value: "over-budget", label: "描画が重すぎる", group: "読み込みと失敗" },
    { value: "load-failed", label: "PDF を読み込めない", group: "読み込みと失敗" },
    { value: "orig-match", label: "元の PDF と一致", group: "元の PDF と照合" },
    { value: "orig-mismatch", label: "元の PDF と不一致", group: "元の PDF と照合" },
    { value: "open", label: "契約アドレス入力フォーム", group: "ハッシュなし" },
]

/* 失敗の画面に例として出す理由 */
export const failureReasons: Record<FailureCode, ReasonKey[]> = {
    BAD_ID: ["BAD_ID"],
    NOT_FOUND: ["TX1_NOT_FOUND"],
    NOT_A_CONTRACT: ["TX1_SHAPE"],
    NOT_A_PARTY: ["NOT_IN_META"],
    UNAVAILABLE: ["SPENT_QUERY", "TX1_FETCH"],
    INVALID: ["PAYLOAD_C", "ANCHOR_MISMATCH"],
}

export function isPreset(value: string | null): value is PresetKey {
    return value !== null && value in presets
}

export function finalityOf(scenario: Scenario): "unconfirmed" | "1conf" | "final" {
    if (scenario.confirmations === 0) return "unconfirmed"
    if (scenario.confirmations >= 2 && scenario.inclusion === "CONFIRMED_2SRC") return "final"
    return "1conf"
}

export function formatDateTime(iso: string, locale: string) {
    return new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-US", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Tokyo",
    }).format(new Date(iso))
}

/* 応答の欄に出すものがあるか。閲覧だけの状態では欄ごと出さない */
export function hasResponsePanel(scenario: Scenario, notice?: NoticeKind) {
    return (
        Boolean(notice) ||
        (scenario.role === "counterparty" && scenario.status === "PENDING") ||
        (scenario.role === "issuer" && (scenario.status === "PENDING" || scenario.status === "EXPIRED"))
    )
}
