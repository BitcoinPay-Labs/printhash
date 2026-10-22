/*
 * /c の決まり（SPEC §8.3）を純粋な関数にしたもの。契約アドレスの出どころ、§6 をいつ判定し直すか、
 * いつ PDF を作り直すか、手元の元の PDF との照合
 */
import { bytesEqual, normalizeContractId, renderModeFor, type Source, type StatusReport, toHex } from "@printhash/bsc"

import { AUTO_REFRESH_SECONDS, NOT_FOUND_RETRY_SECONDS, NOT_FOUND_RETRY_WINDOW_SECONDS } from "#lib/contract/status.js"

export type ContractTarget =
    | { readonly kind: "none" }
    | { readonly kind: "bad"; readonly input: string }
    | { readonly kind: "id"; readonly id: string }

function safeDecode(s: string): string {
    try {
        return decodeURIComponent(s)
    } catch {
        return s
    }
}

/* location.hash（優先）か ?id= から契約アドレスを読む */
export function contractTarget(hash: string, search: string): ContractTarget {
    const h = safeDecode(hash.startsWith("#") ? hash.slice(1) : hash).trim()
    const fromHash = h.startsWith("id=") ? h.slice(3).trim() : h
    const raw = fromHash !== "" ? fromHash : (new URLSearchParams(search).get("id") ?? "").trim()
    if (raw === "") return { kind: "none" }
    const id = normalizeContractId(raw)
    return id === null ? { kind: "bad", input: raw.slice(0, 200) } : { kind: "id", id }
}

/* 開いたときのアドレスを鍵の画面を越えて残す。ログイン中にフラグメントを落とすブラウザがあるため */
export const PENDING_TARGET_KEY = "printhash.pendingContract"

export function resolveTarget(fromUrl: ContractTarget, pending: string | null): ContractTarget {
    if (fromUrl.kind !== "none" || pending === null) return fromUrl
    const id = normalizeContractId(pending)
    return id === null ? fromUrl : { kind: "id", id }
}

export interface RefreshInput {
    readonly status: StatusReport["status"]
    readonly autoRefresh: boolean
    readonly notFoundSinceMs: number | null
    readonly nowMs: number
    readonly failures?: number
}

export const REFRESH_BACKOFF_MAX_MS = 300_000

/* ふだんは 30 秒。n 回続けて失敗したら 30 秒 × 2^(n−1)、最長 5 分 */
export function refreshBackoffMs(failures: number): number {
    const base = AUTO_REFRESH_SECONDS * 1000
    if (failures <= 1) return base
    return Math.min(REFRESH_BACKOFF_MAX_MS, base * 2 ** (failures - 1))
}

/* NOT_FOUND は 5 秒ごとに最長 60 秒。PENDING、EXPIRED、SUBMITTED と、Tx2 が 2 承認未満の終わった状態は 30 秒ごと */
export function nextRefreshDelayMs(input: RefreshInput): number | null {
    if (input.status === "NOT_FOUND") {
        const since = input.notFoundSinceMs ?? input.nowMs
        return input.nowMs - since < NOT_FOUND_RETRY_WINDOW_SECONDS * 1000 ? NOT_FOUND_RETRY_SECONDS * 1000 : null
    }
    return input.autoRefresh ? refreshBackoffMs(input.failures ?? 0) : null
}

export interface RunView {
    readonly report: StatusReport | null
    readonly failure: StatusReport | null
    readonly failures: number
    readonly notFoundSinceMs: number | null
}

export const INITIAL_RUN_VIEW: RunView = Object.freeze({
    report: null,
    failure: null,
    failures: 0,
    notFoundSinceMs: null,
})

export function isKeepableView(r: StatusReport | null): boolean {
    if (r === null || r.contract === undefined) return false
    return r.status !== "BAD_ID" && r.status !== "NOT_FOUND" && r.status !== "UNAVAILABLE" && r.status !== "NOT_A_PARTY"
}

/* 復号できた表示のあとの UNAVAILABLE は表示を残して失敗だけ覚える。応答の欄と入力を消さないため */
export function applyRunResult(prev: RunView, r: StatusReport, nowMs: number): RunView {
    if (r.status === "UNAVAILABLE") {
        if (isKeepableView(prev.report)) {
            return { report: prev.report, failure: r, failures: prev.failures + 1, notFoundSinceMs: null }
        }
        if (prev.report?.status === "NOT_FOUND" && notFoundRetrying(prev.notFoundSinceMs, nowMs)) {
            return {
                report: prev.report,
                failure: r,
                failures: prev.failures + 1,
                notFoundSinceMs: prev.notFoundSinceMs,
            }
        }
        return { report: r, failure: null, failures: 0, notFoundSinceMs: null }
    }
    if (r.status === "NOT_FOUND") {
        return { report: r, failure: null, failures: 0, notFoundSinceMs: prev.notFoundSinceMs ?? nowMs }
    }
    return { report: r, failure: null, failures: 0, notFoundSinceMs: null }
}

export function exhaustedFailure(view: RunView, notFoundExhausted: boolean): StatusReport | null {
    return view.report?.status === "NOT_FOUND" && notFoundExhausted ? view.failure : null
}

export function notFoundRetrying(notFoundSinceMs: number | null, nowMs: number): boolean {
    return notFoundSinceMs !== null && nowMs - notFoundSinceMs < NOT_FOUND_RETRY_WINDOW_SECONDS * 1000
}

/* PDF に効くものの鍵。同じなら判定し直しても描き直さない */
export function renderKey(report: StatusReport): string | null {
    const mode = renderModeFor(report)
    if (mode === null || report.contract === undefined || report.id === null) return null
    const onChainAnswer =
        report.status === "EXECUTED" ||
        report.status === "LATE_ACCEPT" ||
        report.status === "DECLINED" ||
        report.status === "CANCELLED"
    return [
        report.id,
        toHex(report.contract.docBytes),
        mode,
        onChainAnswer ? (report.txid2 ?? "") : "",
        onChainAnswer ? String(report.tx2?.height ?? "") : "",
        onChainAnswer ? String(report.inclusion2 ?? "") : "",
    ].join("|")
}

export type OriginalPdfMatch = "match" | "mismatch"

export function compareOriginalPdf(
    sha256: Uint8Array,
    size: number,
    source: Pick<Source, "pdfSha256" | "pdfSize">,
): OriginalPdfMatch {
    return size === source.pdfSize && bytesEqual(sha256, source.pdfSha256) ? "match" : "mismatch"
}

export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array> {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const d = await crypto.subtle.digest("SHA-256", copy.buffer)
    return new Uint8Array(d)
}
