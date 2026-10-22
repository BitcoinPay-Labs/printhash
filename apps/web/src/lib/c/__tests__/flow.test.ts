// メモリ上のリレーに対する /new から /c までの流れ。作成（予約、Tx1、POST）、判定（§6）、
// 応答（spent の再確認、Tx2、POST）、§8.3 のエラーの決まり、.bsc の書き出し

import {
    encodeDoc,
    type Fill,
    Locale,
    makeBscFromStatus,
    Party,
    parsePrivateKeyInput,
    ResponseType,
    renderModeFor,
    type StatusReport,
} from "@printhash/bsc"
import { afterEach, describe, expect, it } from "vitest"

import { renderInputFromStatus } from "#lib/contract/render-input.js"
import { contractActions } from "#lib/contract/status.js"

import { COUNTERPARTY, completeDraft, ISSUER, STROKES } from "../../__tests__/draft-fixtures.js"
import { FakeRelay } from "../../__tests__/fake-relay.js"
import { buildDocDraft, type Draft, PLACEHOLDER_ANCHOR, withAnchor } from "../../new/draft.js"
import { INITIAL_SEND_STATE, sendContract } from "../../new/submit-contract.js"
import {
    buildAndSendResponse,
    canResendSameBytes,
    endResponse,
    needsStatusRerun,
    noticeAfterSendError,
    resendResponse,
    responseInFlight,
    tryBeginResponse,
} from "../respond-flow.js"
import { runStatus } from "../status-run.js"

const NOW = 1_790_000_000
const noSleep = { sleep: async () => undefined }
const COUNTERPARTY_FILL: Fill = { fieldIndex: 1, kind: "strokes", strokes: STROKES }

afterEach(() => endResponse())

async function create(relay: FakeRelay, draft: Draft = completeDraft()) {
    const built = buildDocDraft(draft, {
        issuerPub33: ISSUER.pub33,
        counterpartyPub33: COUNTERPARTY.pub33,
        locale: Locale.Ja,
        createdAt: NOW - 100,
    })
    if (!built.ok) throw new Error("build failed")
    const reviewed = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
    if (!reviewed.ok) throw new Error("encode failed")
    const out = await sendContract({
        relay: relay.client(),
        issuerPriv: ISSUER.priv,
        docDraft: built.value,
        reviewedDocBytes: reviewed.value,
        state: INITIAL_SEND_STATE,
        now: () => NOW,
        resend: noSleep,
    })
    if (!out.ok) throw new Error(`send failed: ${JSON.stringify(out.error)}`)
    return out.submitted
}

function status(
    relay: FakeRelay,
    id: string,
    who: "issuer" | "counterparty",
    extra: Partial<Parameters<typeof runStatus>[0]> = {},
) {
    return runStatus({
        id,
        priv: who === "issuer" ? ISSUER.priv : COUNTERPARTY.priv,
        reader: relay.client(),
        network: "mock",
        crossCheck: null,
        now: () => NOW,
        ...extra,
    })
}

function respondAs(
    relay: FakeRelay,
    report: StatusReport,
    who: "issuer" | "counterparty",
    type: ResponseType,
    fills: Fill[] = [],
) {
    return buildAndSendResponse({
        relay: relay.client(),
        reader: relay.client(),
        priv: who === "issuer" ? ISSUER.priv : COUNTERPARTY.priv,
        report,
        type,
        fills,
        reason: type === ResponseType.Accept ? "" : "都合により",
        signedAt: NOW,
        resend: noSleep,
    })
}

function actionsFor(report: StatusReport, now = NOW) {
    return contractActions({
        status: report.status,
        role: report.role,
        now,
        ...(report.contract ? { expiresAt: report.contract.doc.meta.expiresAt } : {}),
        tx2Confirmations: report.tx2?.confirmations ?? null,
        docDecrypted: report.contract !== undefined,
    })
}

describe("create → open → accept", () => {
    it("runs the whole happy path and exports a .bsc", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)

        const pending = await status(relay, sent.txid, "counterparty")
        expect(pending.status).toBe("PENDING")
        expect(pending.role).toBe(Party.Counterparty)
        expect(actionsFor(pending)).toMatchObject({ accept: true, decline: true, cancel: false, autoRefresh: true })

        const out = await respondAs(relay, pending, "counterparty", ResponseType.Accept, [COUNTERPARTY_FILL])
        expect(out.kind).toBe("sent")

        const executed = await status(relay, sent.txid, "counterparty")
        expect(executed.status).toBe("EXECUTED")
        expect(executed.provisional).toBe(true)
        expect(renderModeFor(executed)).toBe("EXECUTED") // ブロックを待たない
        expect(renderInputFromStatus(executed)?.response?.fills).toEqual([COUNTERPARTY_FILL])
        expect(actionsFor(executed)).toMatchObject({
            accept: false,
            decline: false,
            autoRefresh: true,
            pdf: "normal",
            bsc: true,
        })

        const issuerView = await status(relay, sent.txid, "issuer", { localTx1: sent.local })
        expect(issuerView.status).toBe("EXECUTED")
        expect(issuerView.role).toBe(Party.Issuer)

        const bsc = makeBscFromStatus(executed)
        expect(bsc.ok).toBe(true)
    })

    it("refuses ACCEPT without the counterparty’s required fields (no Tx2 built)", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const pending = await status(relay, sent.txid, "counterparty")
        const out = await respondAs(relay, pending, "counterparty", ResponseType.Accept, [])
        expect(out.kind).toBe("not-built")
        if (out.kind !== "not-built") return
        expect(out.error.code).toBe("INVALID_RESPONSE")
        expect(relay.posts.filter((p) => p.path === "/v1/responses")).toHaveLength(0)
    })

    it("a third key is NOT_A_PARTY", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const other = parsePrivateKeyInput("33".repeat(32))
        if (!other.ok) throw new Error("key")
        const r = await runStatus({
            id: sent.txid,
            priv: other.value.priv,
            reader: relay.client(),
            network: "mock",
            crossCheck: null,
        })
        expect(r.status).toBe("NOT_A_PARTY")
        expect(actionsFor(r)).toMatchObject({ switchKey: true, pdf: "none", bsc: false })
    })
})

describe("withdraw / decline and the spent re-check", () => {
    it("issuer withdraws; the counterparty’s later answer is not built (ALREADY_SPENT → re-run §6)", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const issuerPending = await status(relay, sent.txid, "issuer", { localTx1: sent.local })
        expect(actionsFor(issuerPending)).toMatchObject({ cancel: true, accept: false })
        const counterpartyPending = await status(relay, sent.txid, "counterparty")

        expect((await respondAs(relay, issuerPending, "issuer", ResponseType.Cancel)).kind).toBe("sent")
        const cancelled = await status(relay, sent.txid, "counterparty")
        expect(cancelled.status).toBe("CANCELLED")
        expect(cancelled.response?.reason).toBe("都合により")

        const late = await respondAs(relay, counterpartyPending, "counterparty", ResponseType.Accept, [
            COUNTERPARTY_FILL,
        ])
        expect(late.kind).toBe("not-built")
        if (late.kind !== "not-built") return
        expect(late.error.code).toBe("ALREADY_SPENT")
        expect(needsStatusRerun(late.error)).toBe(true)
    })

    it("counterparty declines", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const pending = await status(relay, sent.txid, "counterparty")
        expect((await respondAs(relay, pending, "counterparty", ResponseType.Decline)).kind).toBe("sent")
        expect((await status(relay, sent.txid, "issuer")).status).toBe("DECLINED")
    })
})

describe("POST failures (SPEC §7.1, §8.3)", () => {
    it('CONFLICT is reported as "another answer was recorded first"', async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const pending = await status(relay, sent.txid, "counterparty")
        relay.queue("POST /v1/responses", 409, {
            error: { code: "CONFLICT", message: "spent", spendingTxid: "ee".repeat(32) },
        })
        const out = await respondAs(relay, pending, "counterparty", ResponseType.Accept, [COUNTERPARTY_FILL])
        expect(out.kind).toBe("send-failed")
        if (out.kind !== "send-failed") return
        expect(out.action).toBe("CONFLICT")
        expect(canResendSameBytes(out.action)).toBe(false)
        expect(noticeAfterSendError(out.error, "PENDING")).toBe("CONFLICT")
    })

    it("after an unknown outcome §6 is re-run, the user is warned, and only the same bytes are resent", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay)
        const pending = await status(relay, sent.txid, "counterparty")
        relay.queue("POST /v1/responses", 502, { error: { code: "BROADCAST_FAILED", message: "unknown" } }, 3)
        const out = await respondAs(relay, pending, "counterparty", ResponseType.Accept, [COUNTERPARTY_FILL])
        expect(out.kind).toBe("send-failed")
        if (out.kind !== "send-failed") return
        expect(canResendSameBytes(out.action)).toBe(true)
        const rerun = await status(relay, sent.txid, "counterparty")
        expect(rerun.status).toBe("PENDING")
        expect(noticeAfterSendError(out.error, rerun.status)).toBe("MAY_STILL_APPLY")

        const again = await resendResponse(relay.client(), out.prepared, undefined, noSleep)
        expect(again.kind).toBe("sent")
        const bodies = relay.posts.filter((p) => p.path === "/v1/responses").map((p) => p.body.rawTx)
        expect(bodies).toHaveLength(4)
        expect(new Set(bodies).size).toBe(1)
        expect((await status(relay, sent.txid, "issuer")).status).toBe("EXECUTED")
    })

    it("SUBMITTED while the network has not indexed the answer yet (localTx2)", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        relay.lagSpent = true
        const sent = await create(relay)
        const pending = await status(relay, sent.txid, "counterparty")
        const out = await respondAs(relay, pending, "counterparty", ResponseType.Accept, [COUNTERPARTY_FILL])
        expect(out.kind).toBe("sent")
        if (out.kind !== "sent") return
        const submitted = await status(relay, sent.txid, "counterparty", { localTx2: out.submitted.local })
        expect(submitted.status).toBe("SUBMITTED")
        expect(actionsFor(submitted)).toMatchObject({ accept: false, decline: false, autoRefresh: true })
        expect((await status(relay, sent.txid, "counterparty")).status).toBe("PENDING")
    })
})

describe("deadline", () => {
    it("EXPIRED: the issuer may withdraw, the counterparty only views; responses close 10 min before", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const sent = await create(relay, completeDraft({ expiry: { kind: "date", date: "2030-01-01" } }))
        const open = await status(relay, sent.txid, "counterparty")
        const expiresAt = open.contract?.doc.meta.expiresAt ?? 0
        expect(expiresAt).toBeGreaterThan(NOW)
        expect(actionsFor(open, expiresAt - 601)).toMatchObject({
            accept: true,
            respondClosedByExpiry: false,
            expiryWarning: true,
        })
        expect(actionsFor(open, expiresAt - 600)).toMatchObject({
            accept: false,
            decline: false,
            respondClosedByExpiry: true,
        })

        const expired = await status(relay, sent.txid, "counterparty", { now: () => expiresAt + 1 })
        expect(expired.status).toBe("EXPIRED")
        expect(actionsFor(expired, expiresAt + 1)).toMatchObject({ accept: false, decline: false })
        const issuerExpired = await status(relay, sent.txid, "issuer", { now: () => expiresAt + 1 })
        expect(actionsFor(issuerExpired, expiresAt + 1)).toMatchObject({ cancel: true })
    })
})

describe("one response in flight per tab", () => {
    it("claims and releases the single slot", () => {
        expect(tryBeginResponse()).toBe(true)
        expect(responseInFlight()).toBe(true)
        expect(tryBeginResponse()).toBe(false)
        endResponse()
        expect(tryBeginResponse()).toBe(true)
    })
})
