// ジャーナルの記録の型（SPEC §7.2.1 (1)）と、圧縮で残す記録の選び方

export const JournalState = {
    Signed: "SIGNED",
    Submitted: "SUBMITTED",
    Seen: "SEEN",
    Mined: "MINED",
    Conflict: "CONFLICT",
    Failed: "FAILED",
} as const

export type JournalState = (typeof JournalState)[keyof typeof JournalState]

export const JOURNAL_STATES: readonly JournalState[] = Object.values(JournalState)

export function isJournalState(v: unknown): v is JournalState {
    return typeof v === "string" && (JOURNAL_STATES as readonly string[]).includes(v)
}

export type JournalKind = "contract" | "response" | "fanout"

export function isJournalKind(v: unknown): v is JournalKind {
    return v === "contract" || v === "response" || v === "fanout"
}

/** リレー自身の入力（予約入力） */
export interface JournalInput {
    readonly outpoint: string
    readonly satoshis: number
}

/** リレーのものでない入力（Tx2 のマーカー）。EF を作り直すために元の出力を残す */
export interface ForeignInput {
    readonly outpoint: string
    readonly satoshis: number
    readonly scriptHex: string
}

/** 1 件の記録。rawHex は持たず、生 Tx は journal.raw 列に置く */
export interface JournalRecord {
    readonly txid: string
    readonly kind: JournalKind
    readonly reservedInputs: readonly JournalInput[]
    readonly changeOutpoints: readonly string[]
    readonly parentTxids: readonly string[]
    readonly idemKey: string
    readonly state: JournalState
    /** UNIX ミリ秒 */
    readonly updatedAt: number
    /** UNIX ミリ秒 */
    readonly createdAt: number
    readonly clientPartHash?: string
    readonly spendSat: number
    readonly feeSat: number
    readonly spendingTxid?: string
    /** 最初に送った時刻（UNIX ミリ秒）。WoC に 120 秒現れない規則に使う */
    readonly submittedAt?: number
    /** 最後の送信が結果不明だった */
    readonly unknown?: boolean
    /** WoC が Tx を返したことがある */
    readonly wocSeen?: boolean
    readonly foreignInputs?: readonly ForeignInput[]
    /** 署名時の未承認祖先の深さ（参考） */
    readonly depth?: number
}

export interface JournalRow {
    readonly record: JournalRecord
    readonly raw: Uint8Array
}

export function isTerminal(state: JournalState): boolean {
    return state === JournalState.Mined || state === JournalState.Failed
}

const HEX64 = /^[0-9a-f]{64}$/

/** 読み戻した JSON を検査する。壊れた記録は起動を止める（JSONL の途中の破損行と同じ扱い） */
export function parseJournalRecord(json: string): JournalRecord | null {
    let v: unknown
    try {
        v = JSON.parse(json)
    } catch {
        return null
    }
    if (v === null || typeof v !== "object") return null
    const r = v as Record<string, unknown>
    if (typeof r.txid !== "string" || !HEX64.test(r.txid)) return null
    if (!isJournalState(r.state) || !isJournalKind(r.kind)) return null
    if (!Array.isArray(r.reservedInputs) || !Array.isArray(r.changeOutpoints) || !Array.isArray(r.parentTxids))
        return null
    if (typeof r.idemKey !== "string" || typeof r.updatedAt !== "number" || typeof r.createdAt !== "number") return null
    if (typeof r.spendSat !== "number" || typeof r.feeSat !== "number") return null
    return r as unknown as JournalRecord
}

/**
 * 圧縮で残す記録。FAILED は必ず捨てる（失敗した要求の rawTx を残さない。SPEC §7.2）。
 * MINED は retention より新しいものだけ残す（冪等キーの台帳は 24 時間以上）。それ以外は残す
 */
export function retainJournal(records: readonly JournalRecord[], nowMs: number, retentionMs: number): JournalRecord[] {
    const cut = nowMs - retentionMs
    return records
        .filter((r) => !(r.state === JournalState.Failed || (r.state === JournalState.Mined && r.updatedAt < cut)))
        .sort((a, b) => a.createdAt - b.createdAt)
}
