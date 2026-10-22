// End-to-end flows against the in-memory relay: issuer → counterparty → status,
// plus .bsc creation/opening with all §9.3 checks.

import type { PrivateKey } from "@bsv/sdk"
import { describe, expect, it } from "vitest"
import {
    createContract,
    type DocDraft,
    determineStatus,
    estimatePayloadC,
    makeBsc,
    makeBscFromStatus,
    openBsc,
    Party,
    publicKeyOf,
    RESERVATION_TTL_SECONDS,
    ResponseType,
    respond,
    respondContextFromStatus,
    type StatusReport,
    submitContract,
    submitResponse,
    toHex,
    txidHexOfRaw,
} from "../src/index"
import { FakeRelay } from "./fake-relay"
import { outsiderPriv, sampleCounterpartyFills, sampleDoc, seededPriv } from "./helpers"

const issuerPriv = seededPriv("flows-issuer")
const counterpartyPriv = seededPriv("flows-counterparty")

function draft(expiresAt = 0): DocDraft {
    const d = sampleDoc()
    const { anchor: _anchor, ...meta } = d.meta
    void _anchor
    return {
        ...d,
        meta: {
            ...meta,
            issuerPub: publicKeyOf(issuerPriv),
            counterpartyPub: publicKeyOf(counterpartyPriv),
            expiresAt,
        },
    }
}

async function issue(relay: FakeRelay, expiresAt = 0) {
    const client = relay.client()
    const res = await client.reserve()
    if (!res.ok) throw new Error(res.error.message)
    const created = await createContract({
        issuerPriv,
        doc: draft(expiresAt),
        reservation: res.value,
        now: () => relay.now,
    })
    if (!created.ok) throw new Error(created.error.message)
    const sub = await submitContract(client, created.value, { now: () => relay.now })
    if (!sub.ok) throw new Error(sub.error.message)
    return { client, created: created.value, sub: sub.value }
}

function status(
    relay: FakeRelay,
    id: string,
    priv: PrivateKey,
    extra: Partial<Parameters<typeof determineStatus>[0]> = {},
): Promise<StatusReport> {
    return determineStatus({
        id,
        priv,
        chain: relay.client(),
        network: "mock",
        now: () => relay.now,
        crossCheck: relay.chain.crossCheck,
        ...extra,
    })
}

describe("issuer → counterparty → status (mock network)", () => {
    it("ACCEPT round trip reaches EXECUTED, then a mined, verified block", async () => {
        const relay = new FakeRelay()
        const { client, created, sub } = await issue(relay)
        expect(sub.txid).toBe(txidHexOfRaw(fromHexStr(sub.local.rawTx)))
        expect(sub.local.submittedAt).toBe(relay.now)
        expect(created.payloadBytes).toBe(created.payloadC.length)
        const est = estimatePayloadC(draft(), issuerPriv)
        expect(est.ok && est.value.payloadBytes).toBe(created.payloadBytes)
        expect(est.ok && est.value.fits).toBe(true)

        // Issuer sees PENDING from the local Tx1 even before reading the chain.
        const issuerView = await status(relay, sub.txid, issuerPriv, { localTx1: sub.local })
        expect(issuerView.status).toBe("PENDING")
        expect(issuerView.role).toBe(Party.Issuer)
        expect(issuerView.tx1Source).toBe("local")

        // Counterparty opens and accepts.
        const cpView = await status(relay, sub.txid, counterpartyPriv)
        expect(cpView.status).toBe("PENDING")
        expect(cpView.role).toBe(Party.Counterparty)
        expect(cpView.contract?.doc.meta.title).toBe(created.doc.meta.title)
        const ctx = respondContextFromStatus(cpView)
        expect(ctx).not.toBeNull()
        const prepared = await respond({
            priv: counterpartyPriv,
            ...ctx!,
            type: ResponseType.Accept,
            signedAt: relay.now,
            fills: sampleCounterpartyFills,
            chain: client,
        })
        expect(prepared.ok).toBe(true)
        if (!prepared.ok) return
        expect(prepared.value.role).toBe(Party.Counterparty)
        const sent = await submitResponse(client, prepared.value, { now: () => relay.now })
        expect(sent.ok).toBe(true)
        if (!sent.ok) return

        const after = await status(relay, sub.txid, counterpartyPriv, { localTx2: sent.value.local })
        expect(after.status).toBe("EXECUTED")
        expect(after.txid2).toBe(sent.value.txid)
        expect(after.provisional).toBe(true)
        expect(after.tx2Finality).toBe("unconfirmed")

        // Mine Tx1 and Tx2 and one more block.
        relay.chain.mine([sub.txid], relay.now + 60)
        relay.chain.mine([sent.value.txid, "ab".repeat(32)], relay.now + 120)
        relay.chain.mine(["cd".repeat(32)], relay.now + 180)
        const mined = await status(relay, sub.txid, issuerPriv)
        expect(mined.status).toBe("EXECUTED")
        expect(mined.role).toBe(Party.Issuer)
        expect(mined.inclusion1).toBe("MOCK")
        expect(mined.inclusion2).toBe("MOCK")
        expect(mined.tx2?.height).toBe(relay.chain.blocks[1]!.height)
        expect(mined.tx1Finality).toBe("1conf")

        // Responding again is refused locally (spent) and by the relay (CONFLICT).
        const again = await respond({
            priv: counterpartyPriv,
            ...ctx!,
            type: ResponseType.Decline,
            signedAt: relay.now,
            reason: "changed my mind",
            chain: client,
        })
        expect(!again.ok && again.error.code).toBe("ALREADY_SPENT")
        if (!again.ok) expect(again.error.spendingTxid).toBe(sent.value.txid)
        const blind = await respond({
            priv: counterpartyPriv,
            ...ctx!,
            type: ResponseType.Decline,
            signedAt: relay.now,
            reason: "no",
        })
        expect(blind.ok).toBe(true)
        if (blind.ok) {
            const conflict = await submitResponse(client, blind.value, { sleep: async () => undefined })
            expect(!conflict.ok && conflict.error.code).toBe("CONFLICT")
            if (!conflict.ok) expect(conflict.error.spendingTxid).toBe(sent.value.txid)
        }
        // Re-sending the identical bytes is idempotent.
        const resent = await submitResponse(client, prepared.value)
        expect(resent.ok && resent.value.txid).toBe(sent.value.txid)

        // .bsc from the status report, opened with and without the chain and key.
        const bsc = makeBscFromStatus(mined)
        expect(bsc.ok).toBe(true)
        if (!bsc.ok) return
        const offline = await openBsc({ bytes: bsc.value, network: "mock", now: () => relay.now })
        expect(offline.ok).toBe(true)
        if (offline.ok) {
            expect(offline.value.onChainConfirmed).toBe(false)
            expect(offline.value.chainCheck).toBe("NOT_CHECKED")
            expect(offline.value.status.status).toBe("EXECUTED")
            expect(offline.value.status.role).toBeNull()
            expect(offline.value.status.markerCheck).toBe("SKIPPED")
            expect(offline.value.txid2).toBe(sent.value.txid)
        }
        const online = await openBsc({
            bytes: bsc.value,
            priv: counterpartyPriv,
            chain: relay.client(),
            network: "mock",
            crossCheck: relay.chain.crossCheck,
            now: () => relay.now,
        })
        expect(online.ok).toBe(true)
        if (online.ok) {
            expect(online.value.onChainConfirmed).toBe(true)
            expect(online.value.chainCheck).toBe("CONFIRMED")
            expect(online.value.status.status).toBe("EXECUTED")
            expect(online.value.status.role).toBe(Party.Counterparty)
            expect(online.value.status.markerCheck).toBe("MATCH")
            expect(online.value.status.inclusion2).toBe("MOCK")
            expect(online.value.fileStatus.markerCheck).toBe("MATCH")
        }
        const outsider = await openBsc({ bytes: bsc.value, priv: outsiderPriv, network: "mock" })
        expect(outsider.ok && outsider.value.status.markerCheck).toBe("SKIPPED")
    })

    it("DECLINE and CANCEL", async () => {
        const relay = new FakeRelay("relay-2")
        const a = await issue(relay)
        const v = await status(relay, a.sub.txid, counterpartyPriv)
        const d = await respond({
            priv: counterpartyPriv,
            ...respondContextFromStatus(v)!,
            type: ResponseType.Decline,
            signedAt: relay.now,
            reason: "条件が合いません",
        })
        if (!d.ok) throw new Error(d.error.message)
        expect((await submitResponse(a.client, d.value)).ok).toBe(true)
        const dv = await status(relay, a.sub.txid, issuerPriv)
        expect(dv.status).toBe("DECLINED")
        expect(dv.response?.reason).toBe("条件が合いません")

        const b = await issue(relay)
        const iv = await status(relay, b.sub.txid, issuerPriv)
        const c = await respond({
            priv: issuerPriv,
            ...respondContextFromStatus(iv)!,
            type: ResponseType.Cancel,
            signedAt: relay.now,
            reason: "withdrawn",
        })
        if (!c.ok) throw new Error(c.error.message)
        expect(c.value.role).toBe(Party.Issuer)
        expect((await submitResponse(b.client, c.value)).ok).toBe(true)
        expect((await status(relay, b.sub.txid, counterpartyPriv)).status).toBe("CANCELLED")
    })

    it("expiry: EXPIRED while unanswered, LATE_ACCEPT for a late block, PENDING .bsc", async () => {
        const relay = new FakeRelay("relay-3")
        const expiresAt = relay.now + 3600
        const a = await issue(relay, expiresAt)
        // .bsc before any response.
        const pending = await status(relay, a.sub.txid, counterpartyPriv)
        expect(pending.status).toBe("PENDING")
        const bsc = makeBscFromStatus(pending)
        if (!bsc.ok) throw new Error(bsc.error.message)
        const opened = await openBsc({
            bytes: bsc.value,
            priv: issuerPriv,
            network: "mock",
            now: () => relay.now,
            chain: relay.client(),
        })
        expect(opened.ok && opened.value.status.status).toBe("PENDING")
        expect(opened.ok && opened.value.chainCheck).toBe("CONFIRMED")

        relay.now = expiresAt + 1
        expect((await status(relay, a.sub.txid, counterpartyPriv)).status).toBe("EXPIRED")
        // The counterparty accepts anyway; the block lands after the grace period.
        const r = await respond({
            priv: counterpartyPriv,
            ...respondContextFromStatus(pending)!,
            type: ResponseType.Accept,
            signedAt: relay.now,
            fills: sampleCounterpartyFills,
        })
        if (!r.ok) throw new Error(r.error.message)
        const sent = await submitResponse(a.client, r.value)
        if (!sent.ok) throw new Error(sent.error.message)
        relay.chain.mine([a.sub.txid], expiresAt - 100)
        relay.chain.mine([sent.value.txid], expiresAt + 7201)
        const late = await status(relay, a.sub.txid, issuerPriv)
        expect(late.status).toBe("LATE_ACCEPT")
        expect(late.t2).toBe(expiresAt + 7201)
        // The earlier PENDING .bsc no longer matches the chain.
        const stale = await openBsc({ bytes: bsc.value, network: "mock", chain: relay.client(), now: () => relay.now })
        expect(stale.ok && stale.value.chainCheck).toBe("SPENT_MISMATCH")
        expect(stale.ok && stale.value.onChainConfirmed).toBe(false)
    })

    it("expiry: an ACCEPT mined on time is never reported late from the device clock", async () => {
        const relay = new FakeRelay("relay-7")
        const expiresAt = relay.now + 3600
        const a = await issue(relay, expiresAt)
        const cpView = await status(relay, a.sub.txid, counterpartyPriv)
        const r = await respond({
            priv: counterpartyPriv,
            ...respondContextFromStatus(cpView)!,
            type: ResponseType.Accept,
            signedAt: relay.now,
            fills: sampleCounterpartyFills,
        })
        if (!r.ok) throw new Error(r.error.message)
        const sent = await submitResponse(a.client, r.value)
        if (!sent.ok) throw new Error(sent.error.message)
        relay.chain.mine([a.sub.txid], relay.now + 60)
        relay.chain.mine([sent.value.txid], relay.now + 120) // well before expiresAt
        for (let i = 0; i < 6; i++) relay.chain.mine([String(i).repeat(64)], relay.now + 180 + 600 * i)
        relay.now = expiresAt + 3 * 7200

        const mined = await status(relay, a.sub.txid, issuerPriv)
        expect(mined.status).toBe("EXECUTED")
        expect(mined.expiryBasis).toBe("block")

        // Transient proof failure long after the expiry: undetermined (retry), not LATE_ACCEPT.
        relay.chain.fail.getProof = { code: "UPSTREAM", message: "down", source: "relay" }
        const gap = await status(relay, a.sub.txid, issuerPriv)
        expect(gap.status).toBe("UNAVAILABLE")
        expect(gap.expiryBasis).toBe("unknown")
        expect(gap.tx2?.confirmations).toBe(7)
        relay.chain.fail = {}

        // .bsc opened without the chain: the file cannot prove T2 → undetermined, not LATE_ACCEPT.
        const bsc = makeBscFromStatus(mined)
        if (!bsc.ok) throw new Error(bsc.error.message)
        const offline = await openBsc({ bytes: bsc.value, network: "mock", now: () => relay.now })
        expect(offline.ok).toBe(true)
        if (offline.ok) {
            expect(offline.value.status.status).not.toBe("LATE_ACCEPT")
            expect(offline.value.status.status).toBe("UNAVAILABLE")
            expect(offline.value.status.expiryBasis).toBe("unknown")
            expect(offline.value.onChainConfirmed).toBe(false)
        }
        // With the chain the verified block time decides.
        const online = await openBsc({
            bytes: bsc.value,
            network: "mock",
            chain: relay.client(),
            crossCheck: relay.chain.crossCheck,
            now: () => relay.now,
        })
        expect(online.ok && online.value.status.status).toBe("EXECUTED")
        expect(online.ok && online.value.onChainConfirmed).toBe(true)
    })
})

describe("flow input validation", () => {
    it("createContract errors", async () => {
        const relay = new FakeRelay("relay-4")
        const res = await relay.client().reserve()
        if (!res.ok) throw new Error("reserve")
        // The local deadline is measured on the device clock from the reserve request.
        expect(res.value.localExpiresAt).toBe(relay.now + RESERVATION_TTL_SECONDS)
        const expired = await createContract({
            issuerPriv,
            doc: draft(),
            reservation: res.value,
            now: () => res.value.localExpiresAt,
        })
        expect(!expired.ok && expired.error.code).toBe("RESERVATION_EXPIRED")
        const justInTime = await createContract({
            issuerPriv,
            doc: draft(),
            reservation: res.value,
            now: () => res.value.localExpiresAt - 1,
        })
        expect(justInTime.ok).toBe(true)
        const wrongKey = await createContract({
            issuerPriv: counterpartyPriv,
            doc: draft(),
            reservation: res.value,
            now: () => relay.now,
        })
        expect(!wrongKey.ok && wrongKey.error.code).toBe("INVALID_DOC")
        const d = draft()
        const samePub = await createContract({
            issuerPriv,
            doc: { ...d, meta: { ...d.meta, counterpartyPub: d.meta.issuerPub } },
            reservation: res.value,
            now: () => relay.now,
        })
        expect(!samePub.ok && samePub.error.code).toBe("INVALID_DOC")
        const noTitle = await createContract({
            issuerPriv,
            doc: { ...d, meta: { ...d.meta, title: "" } },
            reservation: res.value,
            now: () => relay.now,
        })
        expect(!noTitle.ok && noTitle.error.code).toBe("INVALID_DOC")
        if (!noTitle.ok) expect(noTitle.error.codec?.rule).toBe("CHARS")
        expect(estimatePayloadC({ ...d, meta: { ...d.meta, title: "" } }, issuerPriv).ok).toBe(false)
    })

    it("device clock skew vs the relay clock does not make a fresh reservation look expired", async () => {
        // The relay's expiresAt is on the server clock; the device may be ahead or behind.
        for (const skew of [RESERVATION_TTL_SECONDS, RESERVATION_TTL_SECONDS + 3600, -3600]) {
            const relay = new FakeRelay(`relay-skew-${skew}`)
            const deviceNow = () => relay.now + skew
            const client = relay.client({ deviceNow })
            const res = await client.reserve()
            if (!res.ok) throw new Error(res.error.message)
            expect(res.value.expiresAt).toBe(relay.now + RESERVATION_TTL_SECONDS) // server clock, data only
            expect(res.value.localExpiresAt).toBe(deviceNow() + RESERVATION_TTL_SECONDS)
            const created = await createContract({ issuerPriv, doc: draft(), reservation: res.value, now: deviceNow })
            expect(created.ok, `skew ${skew}`).toBe(true)
            if (!created.ok) continue
            const sub = await submitContract(client, created.value, { now: deviceNow })
            expect(sub.ok, `skew ${skew}`).toBe(true)
        }
        // Without a local deadline the relay is authoritative (RESERVATION_INVALID ⇒ rebuild).
        const relay = new FakeRelay("relay-skew-nolocal")
        const res = await relay.client().reserve()
        if (!res.ok) throw new Error(res.error.message)
        const { localExpiresAt: _l, ...serverOnly } = res.value
        void _l
        const created = await createContract({
            issuerPriv,
            doc: draft(),
            reservation: serverOnly,
            now: () => res.value.expiresAt + 10_000,
        })
        expect(created.ok).toBe(true)
    })

    it("respond errors", async () => {
        const relay = new FakeRelay("relay-5")
        const a = await issue(relay)
        const v = await status(relay, a.sub.txid, counterpartyPriv)
        const ctx = respondContextFromStatus(v)!
        const base = { ...ctx, signedAt: relay.now, fills: sampleCounterpartyFills }
        const wrongRole = await respond({ ...base, priv: issuerPriv, type: ResponseType.Accept })
        expect(!wrongRole.ok && wrongRole.error.code).toBe("WRONG_ROLE")
        const wrongRole2 = await respond({ ...base, priv: counterpartyPriv, type: ResponseType.Cancel, fills: [] })
        expect(!wrongRole2.ok && wrongRole2.error.code).toBe("WRONG_ROLE")
        const outsider = await respond({ ...base, priv: outsiderPriv, type: ResponseType.Accept })
        expect(!outsider.ok && outsider.error.code).toBe("NOT_A_PARTY")
        const badTxid = await respond({ ...base, txid1: "nope", priv: counterpartyPriv, type: ResponseType.Accept })
        expect(!badTxid.ok && badTxid.error.code).toBe("BAD_TXID")
        const wrongTx = await respond({
            ...base,
            rawTx1: a.created.tx1.raw,
            priv: counterpartyPriv,
            type: ResponseType.Accept,
        })
        expect(!wrongTx.ok && wrongTx.error.code).toBe("TX1_MISMATCH")
        const missing = await respond({ ...base, fills: [], priv: counterpartyPriv, type: ResponseType.Accept })
        expect(!missing.ok && missing.error.code).toBe("INVALID_RESPONSE")
        const wrongN = await respond({
            ...base,
            n: new Uint8Array(16),
            priv: counterpartyPriv,
            type: ResponseType.Accept,
        })
        expect(!wrongN.ok && wrongN.error.code).toBe("MARKER_MISMATCH")
        const down = await respond({
            ...base,
            priv: counterpartyPriv,
            type: ResponseType.Accept,
            chain: {
                ...relay.chain,
                getSpent: async () => ({ ok: false, error: { code: "NETWORK", message: "down", source: "relay" } }),
            } as never,
        })
        expect(!down.ok && down.error.code).toBe("UNAVAILABLE")
        expect(respondContextFromStatus({ ...v, contract: undefined } as StatusReport)).toBeNull()
    })

    it("makeBsc / openBsc reject inconsistent or tampered files", async () => {
        const relay = new FakeRelay("relay-6")
        const a = await issue(relay)
        const v = await status(relay, a.sub.txid, counterpartyPriv)
        const good = makeBsc({
            txid1: a.sub.txid,
            k: v.k!,
            contractPlainBytes: v.contractPlainBytes!,
            rawTx1: v.rawTx1!,
        })
        expect(good.ok).toBe(true)
        const wrongTxid = makeBsc({
            txid1: "ab".repeat(32),
            k: v.k!,
            contractPlainBytes: v.contractPlainBytes!,
            rawTx1: v.rawTx1!,
        })
        expect(wrongTxid.ok).toBe(false)
        expect(makeBsc({ txid1: "x", k: v.k!, contractPlainBytes: v.contractPlainBytes!, rawTx1: v.rawTx1! }).ok).toBe(
            false,
        )
        if (!good.ok) return
        // Wrong K: decrypts nothing.
        const wrongK = makeBsc({
            txid1: a.sub.txid,
            k: new Uint8Array(32).fill(7),
            contractPlainBytes: v.contractPlainBytes!,
            rawTx1: v.rawTx1!,
        })
        if (!wrongK.ok) throw new Error("wrongK")
        const o1 = await openBsc({ bytes: wrongK.value, network: "mock" })
        expect(!o1.ok && o1.error.code).toBe("PAYLOAD_C")
        const t = good.value.slice()
        t[t.length - 3]! ^= 1
        const o2 = await openBsc({ bytes: t, network: "mock" })
        expect(o2.ok).toBe(false)
        expect(makeBscFromStatus({ ...v, k: undefined } as StatusReport).ok).toBe(false)
        // Chain unavailable → not confirmed but the file status is still shown.
        const o3 = await openBsc({
            bytes: good.value,
            network: "mock",
            chain: {
                ...relay.chain,
                getTx: async () => ({ ok: false, error: { code: "NETWORK", message: "down", source: "relay" } }),
            } as never,
        })
        expect(o3.ok && o3.value.chainCheck).toBe("UNAVAILABLE")
        expect(o3.ok && o3.value.status.status).toBe("PENDING")
        const o4 = await openBsc({ bytes: good.value, network: "mock", chain: new FakeRelay("empty").client() })
        expect(o4.ok && o4.value.chainCheck).toBe("TX1_NOT_FOUND")
        expect(toHex(good.value.slice(0, 4))).toBe("42534358")
    })
})

function fromHexStr(h: string): Uint8Array {
    const out = new Uint8Array(h.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
    return out
}
