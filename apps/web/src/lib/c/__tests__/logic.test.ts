import { Party, type StatusReport, type TxFinalityInfo } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { testContract } from "#lib/contract/__tests__/fixtures.js"

import {
    applyRunResult,
    compareOriginalPdf,
    contractTarget,
    exhaustedFailure,
    INITIAL_RUN_VIEW,
    isKeepableView,
    nextRefreshDelayMs,
    notFoundRetrying,
    REFRESH_BACKOFF_MAX_MS,
    type RunView,
    refreshBackoffMs,
    renderKey,
    resolveTarget,
    sha256Bytes,
} from "../logic.js"
import { markerStillOpenAfterRerun } from "../respond-flow.js"

const ID = "a1".repeat(32)

describe("contractTarget (/c#<txid>, ?id=)", () => {
    it("reads the hash first, then ?id=", () => {
        expect(contractTarget(`#${ID}`, "")).toEqual({ kind: "id", id: ID })
        expect(contractTarget(`#${ID.toUpperCase()}`, "")).toEqual({ kind: "id", id: ID })
        expect(contractTarget(`#%20${ID}%20`, "")).toEqual({ kind: "id", id: ID })
        expect(contractTarget(`#id=${ID}`, "")).toEqual({ kind: "id", id: ID })
        expect(contractTarget("", `?id=${ID}`)).toEqual({ kind: "id", id: ID })
        expect(contractTarget(`#${ID}`, `?id=${"b2".repeat(32)}`)).toEqual({ kind: "id", id: ID })
    })

    it('distinguishes "nothing given" from BAD_ID (no request for BAD_ID)', () => {
        expect(contractTarget("", "")).toEqual({ kind: "none" })
        expect(contractTarget("#", "?id=")).toEqual({ kind: "none" })
        expect(contractTarget("#xyz", "")).toEqual({ kind: "bad", input: "xyz" })
        expect(contractTarget(`#${ID}0`, "")).toMatchObject({ kind: "bad" })
        expect(contractTarget("#%E0%A4%A", "")).toMatchObject({ kind: "bad" })
    })
})

describe("automatic re-runs (SPEC §8.3)", () => {
    it("NOT_FOUND: every 5 s for at most 60 s", () => {
        expect(
            nextRefreshDelayMs({ status: "NOT_FOUND", autoRefresh: false, notFoundSinceMs: 1000, nowMs: 1000 }),
        ).toBe(5000)
        expect(
            nextRefreshDelayMs({ status: "NOT_FOUND", autoRefresh: false, notFoundSinceMs: 1000, nowMs: 60_999 }),
        ).toBe(5000)
        expect(
            nextRefreshDelayMs({ status: "NOT_FOUND", autoRefresh: false, notFoundSinceMs: 1000, nowMs: 61_000 }),
        ).toBeNull()
        expect(nextRefreshDelayMs({ status: "NOT_FOUND", autoRefresh: false, notFoundSinceMs: null, nowMs: 5 })).toBe(
            5000,
        )
        expect(notFoundRetrying(1000, 30_000)).toBe(true)
        expect(notFoundRetrying(1000, 61_000)).toBe(false)
        expect(notFoundRetrying(null, 0)).toBe(false)
    })

    it("every 30 s while the operation matrix asks for it, otherwise never", () => {
        expect(nextRefreshDelayMs({ status: "PENDING", autoRefresh: true, notFoundSinceMs: null, nowMs: 0 })).toBe(
            30_000,
        )
        expect(
            nextRefreshDelayMs({ status: "EXECUTED", autoRefresh: false, notFoundSinceMs: null, nowMs: 0 }),
        ).toBeNull()
        expect(
            nextRefreshDelayMs({ status: "UNAVAILABLE", autoRefresh: false, notFoundSinceMs: null, nowMs: 0 }),
        ).toBeNull()
    })
})

function tx2(confirmations: number, height: number | null): TxFinalityInfo {
    return {
        txid: "d4".repeat(32),
        confirmations,
        finality: confirmations >= 1 ? "1conf" : "unconfirmed",
        inclusion: height === null ? null : "RELAY_ONLY",
        inclusionProblem: null,
        blockHash: null,
        height,
        blockTime: null,
    }
}

function report(status: StatusReport["status"], over: Partial<Record<keyof StatusReport, unknown>> = {}): StatusReport {
    return {
        status,
        id: ID,
        role: Party.Counterparty,
        markerCheck: "MATCH",
        contract: testContract(),
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        warnings: [],
        ...over,
    } as unknown as StatusReport
}

describe("renderKey (regenerate the PDF only when the RenderInput changes)", () => {
    it("ignores refreshes that do not change the render input", () => {
        expect(renderKey(report("PENDING"))).toBe(renderKey(report("PENDING", { tx1: tx2(3, 10) })))
    })

    it("changes with the mode, the answer and its block", () => {
        const pending = renderKey(report("PENDING"))
        const expired = renderKey(report("EXPIRED"))
        const execUnconf = renderKey(report("EXECUTED", { txid2: "d4".repeat(32), tx2: tx2(0, null) }))
        const exec = renderKey(
            report("EXECUTED", { txid2: "d4".repeat(32), tx2: tx2(1, 100), inclusion2: "RELAY_ONLY" }),
        )
        expect(new Set([pending, expired, execUnconf, exec]).size).toBe(4)
    })

    it("is null when nothing can be rendered", () => {
        expect(renderKey(report("NOT_A_PARTY", { contract: undefined }))).toBeNull()
        expect(renderKey(report("UNAVAILABLE"))).toBeNull()
        expect(renderKey(report("INVALID"))).not.toBeNull()
    })
})

describe("original PDF comparison (local only)", () => {
    it("hashes with WebCrypto and compares SHA-256 and size with SOURCE", async () => {
        const abc = new TextEncoder().encode("abc")
        const d = await sha256Bytes(abc)
        expect(Buffer.from(d).toString("hex")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        expect(compareOriginalPdf(d, 3, { pdfSha256: d, pdfSize: 3 })).toBe("match")
        expect(compareOriginalPdf(d, 4, { pdfSha256: d, pdfSize: 3 })).toBe("mismatch")
        expect(compareOriginalPdf(new Uint8Array(32), 3, { pdfSha256: d, pdfSize: 3 })).toBe("mismatch")
    })
})

// WEB-6: 定期の更新中の一時的な UNAVAILABLE で、復号した表示（応答の欄、開いた確認、入力した理由）を置き換えず、更新も止めない
describe("a failed refresh keeps the last good view (SPEC §8.3)", () => {
    const unavailable = report("UNAVAILABLE", {
        contract: undefined,
        role: null,
        reason: { code: "TX1_UNAVAILABLE", message: "x" },
    })

    it("keeps a decrypted PENDING view through UNAVAILABLE and keeps polling with backoff", () => {
        const pending = report("PENDING")
        let v: RunView = applyRunResult(INITIAL_RUN_VIEW, pending, 0)
        expect(v).toEqual({ report: pending, failure: null, failures: 0, notFoundSinceMs: null })
        const delays: Array<number | null> = []
        for (let i = 1; i <= 6; i++) {
            v = applyRunResult(v, unavailable, i)
            expect(v.report).toBe(pending)
            expect(v.failure).toBe(unavailable)
            expect(v.failures).toBe(i)
            delays.push(
                nextRefreshDelayMs({
                    status: (v.report as NonNullable<typeof v.report>).status,
                    autoRefresh: true,
                    notFoundSinceMs: v.notFoundSinceMs,
                    nowMs: i,
                    failures: v.failures,
                }),
            )
        }
        expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, REFRESH_BACKOFF_MAX_MS, REFRESH_BACKOFF_MAX_MS])
        // 次に成功した判定で表示を置き換え、間隔を戻す
        const executed = report("EXECUTED")
        v = applyRunResult(v, executed, 7)
        expect(v).toEqual({ report: executed, failure: null, failures: 0, notFoundSinceMs: null })
    })

    it("only decrypted, displayable views are kept; UNAVAILABLE on first load still shows the error screen", () => {
        expect(isKeepableView(report("PENDING"))).toBe(true)
        expect(isKeepableView(report("INVALID_RESPONSE"))).toBe(true)
        expect(isKeepableView(report("NOT_A_PARTY"))).toBe(false)
        expect(isKeepableView(report("INVALID", { contract: undefined }))).toBe(false)
        expect(isKeepableView(null)).toBe(false)
        expect(applyRunResult(INITIAL_RUN_VIEW, unavailable, 0)).toEqual({
            report: unavailable,
            failure: null,
            failures: 0,
            notFoundSinceMs: null,
        })
        const notAParty = report("NOT_A_PARTY", { contract: undefined })
        expect(applyRunResult(applyRunResult(INITIAL_RUN_VIEW, notAParty, 0), unavailable, 1).report).toBe(unavailable)
    })

    it("UNAVAILABLE inside the NOT_FOUND window keeps retrying every 5 s; afterwards the failure is shown", () => {
        const notFound = report("NOT_FOUND", { contract: undefined, role: null })
        let v = applyRunResult(INITIAL_RUN_VIEW, notFound, 1_000)
        expect(v.notFoundSinceMs).toBe(1_000)
        v = applyRunResult(v, unavailable, 6_000)
        expect(v.report).toBe(notFound)
        expect(v.notFoundSinceMs).toBe(1_000)
        expect(
            nextRefreshDelayMs({
                status: (v.report as NonNullable<typeof v.report>).status,
                autoRefresh: false,
                notFoundSinceMs: v.notFoundSinceMs,
                nowMs: 6_000,
                failures: v.failures,
            }),
        ).toBe(5_000)
        expect(exhaustedFailure(v, false)).toBeNull()
        expect(exhaustedFailure(v, true)).toBe(unavailable)
        // 待つ時間を過ぎたら、UNAVAILABLE が NOT_FOUND の表示を置き換える
        expect(applyRunResult(v, unavailable, 62_000).report).toBe(unavailable)
    })

    it("backoff: 30 s for the first failure, doubling, capped at 5 min", () => {
        expect(refreshBackoffMs(0)).toBe(30_000)
        expect(refreshBackoffMs(1)).toBe(30_000)
        expect(refreshBackoffMs(2)).toBe(60_000)
        expect(refreshBackoffMs(20)).toBe(REFRESH_BACKOFF_MAX_MS)
    })

    it("a same-bytes resend survives an UNAVAILABLE re-run after a failed POST (§7.1)", () => {
        expect(markerStillOpenAfterRerun("PENDING")).toBe(true)
        expect(markerStillOpenAfterRerun("EXPIRED")).toBe(true)
        expect(markerStillOpenAfterRerun("UNAVAILABLE")).toBe(true)
        expect(markerStillOpenAfterRerun("EXECUTED")).toBe(false)
        expect(markerStillOpenAfterRerun(null)).toBe(false)
    })
})

describe("resolveTarget (address kept through the key gate)", () => {
    const id = "90af165d5003855056fa1acdfb2004c2f86c97ca3a6f97d225f724d1014f47ee"
    it("falls back to the pending address when the URL has none", () => {
        expect(resolveTarget({ kind: "none" }, id)).toEqual({ kind: "id", id })
        expect(resolveTarget({ kind: "none" }, id.toUpperCase())).toEqual({ kind: "id", id })
    })
    it("prefers the URL and ignores missing or invalid pending values", () => {
        const other = { kind: "id", id: "ab".repeat(32) } as const
        expect(resolveTarget(other, id)).toBe(other)
        expect(resolveTarget({ kind: "none" }, null)).toEqual({ kind: "none" })
        expect(resolveTarget({ kind: "none" }, "zz")).toEqual({ kind: "none" })
    })
})
