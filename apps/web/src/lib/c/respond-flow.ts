/*
 * /c での応答（SPEC §8.3、§5.3、§7.1）。
 * - 応答はタブで 1 つだけ。確認から POST が終わるまで
 * - Tx2 を作る直前に spent(txid1, 1) を問い直し、もう使われていれば作らずに §6 を判定し直す
 * - Tx2 は 1 回だけ直列化し、ネットワークのエラー、時間切れ、5xx、UPSTREAM、BROADCAST_FAILED（のちに RATE_LIMITED、NO_FUNDS）
 *   のあとは同じバイトだけを送り直す
 * - エラーのあとは次の操作の前に §6 を判定し直す。マーカーがまだ使われていなければ、前の応答が後から効くかもしれないと伝える
 */
import {
    type ChainError,
    type ChainReader,
    type Fill,
    type PreparedResponse,
    type RelayClient,
    type ResendOptions,
    type RespondError,
    ResponseType,
    respond,
    respondContextFromStatus,
    type StatusReport,
    type SubmitErrorAction,
    type SubmittedTx,
    submitErrorAction,
    submitResponse,
} from "@printhash/bsc"

type PrivateKey = Parameters<typeof respond>[0]["priv"]

let inFlight = false

export function tryBeginResponse(): boolean {
    if (inFlight) return false
    inFlight = true
    return true
}

export function endResponse(): void {
    inFlight = false
}

export function responseInFlight(): boolean {
    return inFlight
}

export type RespondStage = "check" | "submit"

export type RespondOutcome =
    | { readonly kind: "sent"; readonly submitted: SubmittedTx; readonly prepared: PreparedResponse }
    | { readonly kind: "not-built"; readonly error: RespondError }
    | {
          readonly kind: "send-failed"
          readonly error: ChainError
          readonly action: SubmitErrorAction
          readonly prepared: PreparedResponse
      }

export interface RespondInput {
    readonly relay: RelayClient
    readonly reader: ChainReader | null
    readonly priv: PrivateKey
    readonly report: StatusReport
    readonly type: ResponseType
    readonly fills: ReadonlyArray<Fill>
    readonly reason: string
    readonly signedAt: number
    readonly onStage?: (stage: RespondStage) => void
    readonly resend?: ResendOptions
}

export async function buildAndSendResponse(input: RespondInput): Promise<RespondOutcome> {
    const ctx = respondContextFromStatus(input.report)
    if (ctx === null)
        return { kind: "not-built", error: { code: "UNAVAILABLE", message: "the contract is not decrypted" } }
    input.onStage?.("check")
    const accept = input.type === ResponseType.Accept
    const prepared = await respond({
        ...ctx,
        priv: input.priv,
        type: input.type,
        signedAt: input.signedAt,
        fills: accept ? [...input.fills].sort((a, b) => a.fieldIndex - b.fieldIndex) : [],
        reason: accept ? "" : input.reason,
        chain: input.reader,
    })
    if (!prepared.ok) return { kind: "not-built", error: prepared.error }
    return resendResponse(input.relay, prepared.value, input.onStage, input.resend)
}

export async function resendResponse(
    relay: RelayClient,
    prepared: PreparedResponse,
    onStage?: (stage: RespondStage) => void,
    resend?: ResendOptions,
): Promise<RespondOutcome> {
    onStage?.("submit")
    const sent = await submitResponse(relay, prepared, resend ?? {})
    if (sent.ok) return { kind: "sent", submitted: sent.value, prepared }
    return { kind: "send-failed", error: sent.error, action: submitErrorAction(sent.error), prepared }
}

export function needsStatusRerun(e: RespondError): boolean {
    return (
        e.code === "ALREADY_SPENT" ||
        e.code === "UNAVAILABLE" ||
        e.code === "TX1_MISMATCH" ||
        e.code === "MARKER_MISMATCH"
    )
}

export function canResendSameBytes(action: SubmitErrorAction): boolean {
    return action === "RESEND_SAME_BYTES" || action === "RETRY_LATER"
}

/* 判定し直しが UNAVAILABLE でも同じバイトの再送は残す（§7.1: 同じバイトなら何度送っても安全） */
export function markerStillOpenAfterRerun(rerunStatus: StatusReport["status"] | null): boolean {
    return rerunStatus === "PENDING" || rerunStatus === "EXPIRED" || rerunStatus === "UNAVAILABLE"
}

export type AfterErrorNotice = "CONFLICT" | "MAY_STILL_APPLY" | null

export function noticeAfterSendError(error: ChainError, rerunStatus: StatusReport["status"] | null): AfterErrorNotice {
    if (error.code === "CONFLICT") return "CONFLICT"
    if (rerunStatus === "PENDING" || rerunStatus === "EXPIRED") return "MAY_STILL_APPLY"
    return null
}
