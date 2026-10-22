/*
 * 「署名して送信」を 1 回押した処理（SPEC §8.2、§7.1）。確認の部品の寿命から切り離す。
 * - タブで 1 つだけ（newContractStore.sending を同じ手番で取る）
 * - 送信中はログアウトを断る。結果のチェーン上の契約アドレスは、この鍵の完了の画面と索引に届けなければならない
 * - 結果は押したセッションにだけ記録する
 * - 完了の画面はストアから出すので、/new を離れたあとに終わっても別のページへは移らない
 */
import type { ChainError, DocDraft, RelayClient, ResendOptions } from "@printhash/bsc"
import { recordIssuedContract } from "#lib/contract-index.js"
import type { IndexStorage } from "#lib/local-index.js"
import { captureSession, holdSession, isSessionCurrent } from "#lib/session.js"
import { beginSend, endSend, failSend, finishCreation, newContractStore, setSendStage } from "./draft-store.js"
import { type SendInput, sendContract } from "./submit-contract.js"

export type SendRunResult = "busy" | "done" | "failed" | "no-session"

export interface SendRunInput {
    readonly relay: RelayClient
    readonly issuerPriv: SendInput["issuerPriv"]
    readonly docDraft: DocDraft
    /* 確認した Doc（0 のアンカー）の encodeDoc */
    readonly reviewedDocBytes: Uint8Array
    readonly now?: () => number
    readonly resend?: ResendOptions
    readonly onRelayError?: (e: ChainError) => void
    readonly storage?: IndexStorage | null
}

export async function runContractSend(input: SendRunInput): Promise<SendRunResult> {
    const session = captureSession()
    if (session === null) return "no-session"
    if (!beginSend()) return "busy"
    const release = holdSession("send-contract")
    try {
        const out = await sendContract({
            relay: input.relay,
            issuerPriv: input.issuerPriv,
            docDraft: input.docDraft,
            reviewedDocBytes: input.reviewedDocBytes,
            state: newContractStore.getState().send,
            onStage: setSendStage,
            ...(input.now ? { now: input.now } : {}),
            ...(input.resend ? { resend: input.resend } : {}),
        })
        // 送信中はログアウトを断るので、ここは誤用への備え。別の鍵の結果を記録も表示もしない
        if (!isSessionCurrent(session) || newContractStore.getState().ownerPubHex !== session.pubHex)
            return "no-session"
        if (out.ok) {
            const title = out.created.doc.meta.title
            // 索引に書けなくても、アドレスは完了の画面に届ける
            const rec = await recordIssuedContract(
                { txid1: out.submitted.txid, title, localTx1: out.submitted.local, session },
                input.storage,
            ).catch(() => ({ entries: [], warning: "STORAGE_UNAVAILABLE" as const }))
            finishCreation({
                txid: out.submitted.txid,
                title,
                indexWarning: rec.warning,
                clockSkewSeconds: out.clockSkewSeconds,
            })
            return "done"
        }
        failSend(out.state, out.error, out.clockSkewSeconds)
        if (out.error.kind === "reserve" || out.error.kind === "submit") input.onRelayError?.(out.error.error)
        return "failed"
    } finally {
        release()
        endSend()
    }
}
