/*
 * 状態の見せ方と、/c でできる操作の表（SPEC §6、§7.3、§8.3）。StatusReport と辞書だけを受け取る純粋な関数
 */
import {
    type ChainError,
    type ContractStatus,
    type Finality,
    type Inclusion,
    Party,
    type StatusReport,
    type TxFinalityInfo,
} from "@printhash/bsc"
import type { Messages } from "#lib/i18n/types.js"

export function isTerminalStatus(status: ContractStatus): boolean {
    return (
        status === "EXECUTED" ||
        status === "LATE_ACCEPT" ||
        status === "DECLINED" ||
        status === "CANCELLED" ||
        status === "INVALID_RESPONSE"
    )
}

/* 見出しに使う部分。一覧の行は保存した値を渡す */
export type StatusLike = Pick<StatusReport, "status" | "provisional" | "expiryBasis"> & {
    readonly tx2?: Pick<TxFinalityInfo, "confirmations" | "finality" | "inclusion"> | null
}

/*
 * §6 手順 6 の但し書きを付けた見出し。締結、辞退、取り下げは、応答がネットワークに受け付けられた時点で決まるので、
 * ブロックを待たない。記録を確かめられなかったときとモックのときだけ書き添える
 */
export function statusHeadline(t: Messages, r: StatusLike): string {
    const base = t.status.labels[r.status]
    const terminal =
        r.status === "EXECUTED" || r.status === "DECLINED" || r.status === "CANCELLED" || r.status === "LATE_ACCEPT"
    if (!terminal) return base
    const parts: string[] = []
    const tx2 = r.tx2 ?? null
    if (r.status === "EXECUTED" || r.status === "DECLINED" || r.status === "CANCELLED") {
        const inc = tx2?.inclusion ?? null
        if (inc === "FAILED" || inc === "MOCK") parts.push(t.status.inclusion.short[inc])
        return parts.length === 0 ? base : `${base}${t.status.qualify(parts)}`
    }
    if (r.provisional) {
        parts.push(t.status.provisional)
        const conf = tx2?.confirmations ?? null
        if (conf === null || conf < 1) parts.push(t.status.finality.unconfirmed)
        else parts.push(t.status.confirmations(conf))
        const inc = tx2?.inclusion ?? null
        if (inc === "RELAY_ONLY" || inc === "FAILED" || inc === "MOCK") parts.push(t.status.inclusion.short[inc])
        if (r.expiryBasis === "device") parts.push(t.status.deviceTime)
    } else {
        parts.push(t.status.final)
    }
    return `${base}${t.status.qualify(parts)}`
}

/* §7.3 の 1 つの Tx の記録の確かめの文言。「SPV で検証済み」とは言わない */
export function inclusionText(
    t: Messages,
    info: Pick<TxFinalityInfo, "inclusion" | "height" | "confirmations"> | null,
): string {
    if (info === null) return t.status.inclusion.unknown
    const h = info.height
    switch (info.inclusion as Inclusion | null) {
        case "CONFIRMED_2SRC":
            return h === null ? t.status.inclusion.unknown : t.status.inclusion.CONFIRMED_2SRC(h)
        case "RELAY_ONLY":
            return h === null ? t.status.inclusion.unknown : t.status.inclusion.RELAY_ONLY(h)
        case "MOCK":
            return h === null ? t.status.inclusion.unknown : t.status.inclusion.MOCK(h)
        case "FAILED":
            return t.status.inclusion.FAILED
        default:
            return t.status.inclusion.unknown
    }
}

export function finalityText(t: Messages, f: Finality | null): string {
    return f === null ? t.common.none : t.status.finality[f]
}

/* チェーンのエラーの文言。コードだけから作り、メッセージは使わない */
export function chainErrorText(t: Messages, e: Pick<ChainError, "code" | "detail">): string {
    const base = t.chainErrors[e.code]
    if (e.code === "BAD_RESPONSE" && e.detail !== undefined) return `${base} ${t.submitVerify[e.detail]}`
    return base
}

/* 期限の判定に要るブロックの時刻を確かめられなかった UNAVAILABLE には、専用の文言を出す */
export function statusReasonText(
    t: Messages,
    r: Pick<StatusReport, "status" | "reason" | "expiryBasis">,
): string | null {
    if (r.status === "UNAVAILABLE" && r.expiryBasis === "unknown") return t.status.expiryUndetermined
    return r.reason ? t.status.reasons[r.reason.code] : null
}

export function roleLabel(t: Messages, role: Party | null): string {
    if (role === null) return t.common.none
    return role === Party.Issuer ? t.status.role.issuer : t.status.role.counterparty
}

/* 期限の 10 分前で応答を締める（§8.3） */
export const RESPOND_CUTOFF_SECONDS = 600
/* 締め切りの 10 分前から残り時間を出す */
export const EXPIRY_WARNING_SECONDS = 600
export const AUTO_REFRESH_SECONDS = 30
export const NOT_FOUND_RETRY_SECONDS = 5
export const NOT_FOUND_RETRY_WINDOW_SECONDS = 60

export interface ActionInput {
    readonly status: ContractStatus
    readonly role: Party | null
    /* 端末の時刻の UNIX 秒 */
    readonly now: number
    /* META.expiresAt（0 は期限なし）。復号できていなければ undefined */
    readonly expiresAt?: number
    readonly tx2Confirmations?: number | null
    readonly expiryBasis?: StatusReport["expiryBasis"]
    /* 文書を復号できた（無効の系統では「未締結」の透かし付きの PDF にする） */
    readonly docDecrypted: boolean
}

export interface ContractActions {
    readonly cancel: boolean
    readonly accept: boolean
    readonly decline: boolean
    /* 相手の PENDING で、期限の 10 分前を過ぎた。同意と辞退を押せない形で見せる */
    readonly respondClosedByExpiry: boolean
    readonly expiryWarning: boolean
    readonly autoRefresh: boolean
    readonly notFoundRetry: boolean
    readonly retry: boolean
    readonly switchKey: boolean
    readonly pdf: "none" | "normal" | "invalid-watermark"
    readonly bsc: boolean
}

export function contractActions(input: ActionInput): ContractActions {
    const { status, role, now, docDecrypted } = input
    const expiresAt = input.expiresAt ?? 0
    const isIssuer = role === Party.Issuer
    const isCounterparty = role === Party.Counterparty
    const cutoff = expiresAt > 0 ? expiresAt - RESPOND_CUTOFF_SECONDS : Number.POSITIVE_INFINITY
    const closed = expiresAt > 0 && now >= cutoff
    const pending = status === "PENDING"
    const conf2 = input.tx2Confirmations ?? 0

    const autoRefresh =
        status === "PENDING" ||
        status === "EXPIRED" ||
        status === "SUBMITTED" ||
        (isTerminalStatus(status) && (conf2 < 2 || input.expiryBasis === "device"))

    let pdf: ContractActions["pdf"] = "none"
    if (docDecrypted) {
        if (status === "NOT_A_CONTRACT" || status === "INVALID" || status === "INVALID_RESPONSE")
            pdf = "invalid-watermark"
        else if (status !== "BAD_ID" && status !== "NOT_FOUND" && status !== "UNAVAILABLE" && status !== "NOT_A_PARTY")
            pdf = "normal"
    }

    return {
        cancel: isIssuer && (status === "PENDING" || status === "EXPIRED"),
        accept: isCounterparty && pending && !closed,
        decline: isCounterparty && pending && !closed,
        respondClosedByExpiry: isCounterparty && pending && closed,
        expiryWarning: isCounterparty && pending && expiresAt > 0 && now >= cutoff - EXPIRY_WARNING_SECONDS,
        autoRefresh,
        notFoundRetry: status === "NOT_FOUND",
        retry: status === "NOT_FOUND" || status === "UNAVAILABLE",
        switchKey: status === "NOT_A_PARTY",
        pdf,
        bsc: docDecrypted && status !== "NOT_A_PARTY",
    }
}
