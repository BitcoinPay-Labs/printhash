/*
 * 「署名して送信」（SPEC §8.2、§7.1 の再送の決まり）。
 * 予約 → META.anchor を入れた Doc → sigI → 圧縮と詰め物 → 暗号化 → Tx1 → POST → §7.1 の答えの確かめ。
 * - Tx1 は 1 回だけ直列化し、ネットワークのエラー、時間切れ、5xx、UPSTREAM、BROADCAST_FAILED、RATE_LIMITED、NO_FUNDS、
 *   予期しない答えのあとは同じバイトだけを送り直す
 * - 作り直す（新しい N、e、K と予約）のは、最初の POST の前か、BAD_SHAPE、TOO_LARGE、SCRIPT_FAILED、RESERVATION_INVALID のあとだけ。
 *   RESERVATION_INVALID のあとは 1 回だけ自動で作り直して送る
 * - 予約の期限は端末の時計だけで測る（予約を送った時刻 + 600 秒）。リレーの時計の expiresAt と比べないので、
 *   時計がずれた端末でも作れる。最終の判断はリレーの RESERVATION_INVALID に任せる
 */
import {
    type ChainError,
    type CreateContractError,
    type CreatedContract,
    createContract,
    type DocDraft,
    type RelayClient,
    type ResendOptions,
    type SubmitErrorAction,
    type SubmittedTx,
    submitContract,
    submitErrorAction,
} from "@printhash/bsc"

import { sameDocExceptAnchor } from "./draft.js"

type PrivateKey = Parameters<typeof createContract>[0]["issuerPriv"]

export const RESERVATION_MARGIN_SECONDS = 30

export const RESERVATION_TTL_SECONDS = 600

export const CLOCK_SKEW_HINT_SECONDS = 120

export interface SendState {
    readonly created: CreatedContract | null
    readonly reservationExpiresAt: number
    readonly attempted: boolean
}

export const INITIAL_SEND_STATE: SendState = { created: null, reservationExpiresAt: 0, attempted: false }

/* 送ったが結果が分からない。下書きを固め、同じバイトの再送か破棄だけにする */
export function isLocked(s: SendState): boolean {
    return s.created !== null && s.attempted
}

export type SendStage = "reserve" | "sign" | "submit"

export type SendError =
    | { readonly kind: "reserve"; readonly error: ChainError }
    | { readonly kind: "create"; readonly error: CreateContractError }
    | { readonly kind: "submit"; readonly error: ChainError; readonly action: SubmitErrorAction }
    | { readonly kind: "mismatch" }

export type SendOutcome =
    | {
          readonly ok: true
          readonly submitted: SubmittedTx
          readonly created: CreatedContract
          readonly clockSkewSeconds: number | null
      }
    | {
          readonly ok: false
          readonly error: SendError
          readonly state: SendState
          readonly clockSkewSeconds: number | null
      }

export interface SendInput {
    readonly relay: RelayClient
    readonly issuerPriv: PrivateKey
    readonly docDraft: DocDraft
    readonly reviewedDocBytes: Uint8Array
    readonly state: SendState
    readonly now?: () => number
    readonly onStage?: (stage: SendStage) => void
    readonly resend?: ResendOptions
}

const defaultNow = (): number => Math.floor(Date.now() / 1000)

type Prepared =
    | {
          readonly ok: true
          readonly state: SendState & { readonly created: CreatedContract }
          readonly clockSkewSeconds: number | null
      }
    | { readonly ok: false; readonly error: SendError; readonly clockSkewSeconds: number | null }

/* 新しい予約から測った、端末の時計とリレーの時計の差（秒）。しきい値以内なら null */
export function reservationClockSkew(sentAt: number, receivedAt: number, relayExpiresAt: number): number | null {
    const relayCreatedAt = relayExpiresAt - RESERVATION_TTL_SECONDS
    const skew =
        relayCreatedAt > receivedAt
            ? receivedAt - relayCreatedAt
            : relayCreatedAt < sentAt
              ? sentAt - relayCreatedAt
              : 0
    return Math.abs(skew) > CLOCK_SKEW_HINT_SECONDS ? skew : null
}

async function prepare(input: SendInput, now: () => number): Promise<Prepared> {
    let clockSkewSeconds: number | null = null
    for (let attempt = 0; attempt < 2; attempt++) {
        input.onStage?.("reserve")
        const sentAt = now()
        const res = await input.relay.reserve()
        if (!res.ok) return { ok: false, error: { kind: "reserve", error: res.error }, clockSkewSeconds }
        clockSkewSeconds = reservationClockSkew(sentAt, now(), res.value.expiresAt)
        const deadline = sentAt + RESERVATION_TTL_SECONDS
        const reservation = { ...res.value, localExpiresAt: deadline }
        input.onStage?.("sign")
        const created = await createContract({ issuerPriv: input.issuerPriv, doc: input.docDraft, reservation, now })
        if (!created.ok) {
            if (created.error.code === "RESERVATION_EXPIRED" && attempt === 0) continue
            return { ok: false, error: { kind: "create", error: created.error }, clockSkewSeconds }
        }
        if (!sameDocExceptAnchor(created.value.doc, input.reviewedDocBytes))
            return { ok: false, error: { kind: "mismatch" }, clockSkewSeconds }
        return {
            ok: true,
            state: { created: created.value, reservationExpiresAt: deadline, attempted: false },
            clockSkewSeconds,
        }
    }
    return {
        ok: false,
        error: { kind: "create", error: { code: "RESERVATION_EXPIRED", message: "the reservation expired twice" } },
        clockSkewSeconds,
    }
}

export async function sendContract(input: SendInput): Promise<SendOutcome> {
    const now = input.now ?? defaultNow
    let state = input.state
    let autoRebuilt = false
    let clockSkewSeconds: number | null = null

    for (;;) {
        if (
            state.created !== null &&
            !state.attempted &&
            state.reservationExpiresAt - now() < RESERVATION_MARGIN_SECONDS
        ) {
            state = INITIAL_SEND_STATE
        }
        let created = state.created
        if (created === null) {
            const p = await prepare(input, now)
            clockSkewSeconds = p.clockSkewSeconds
            if (!p.ok) return { ok: false, error: p.error, state: INITIAL_SEND_STATE, clockSkewSeconds }
            state = p.state
            created = p.state.created
        }

        input.onStage?.("submit")
        const sent = await submitContract(input.relay, created, { ...(input.resend ?? {}), now })
        if (sent.ok) return { ok: true, submitted: sent.value, created, clockSkewSeconds }

        const action = submitErrorAction(sent.error)
        if (action === "REBUILD" || action === "CONFLICT") {
            state = INITIAL_SEND_STATE
            if (sent.error.code === "RESERVATION_INVALID" && !autoRebuilt) {
                autoRebuilt = true
                continue
            }
            return { ok: false, error: { kind: "submit", error: sent.error, action }, state, clockSkewSeconds }
        }
        return {
            ok: false,
            error: { kind: "submit", error: sent.error, action },
            state: { ...state, created, attempted: true },
            clockSkewSeconds,
        }
    }
}
