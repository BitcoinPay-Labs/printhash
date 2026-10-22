import { type DocDraft, encodeDoc, Locale, parseRawTx, txidInternalToHex } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { COUNTERPARTY, completeDraft, ISSUER } from "../../__tests__/draft-fixtures.js"
import { FakeRelay } from "../../__tests__/fake-relay.js"
import { buildDocDraft, PLACEHOLDER_ANCHOR, withAnchor } from "../draft.js"
import {
    INITIAL_SEND_STATE,
    isLocked,
    RESERVATION_MARGIN_SECONDS,
    RESERVATION_TTL_SECONDS,
    reservationClockSkew,
    type SendStage,
    sendContract,
} from "../submit-contract.js"

const NOW = 1_790_000_000
const now = () => NOW
const noSleep = { sleep: async () => undefined }

function reviewed(): { docDraft: DocDraft; bytes: Uint8Array } {
    const built = buildDocDraft(completeDraft(), {
        issuerPub33: ISSUER.pub33,
        counterpartyPub33: COUNTERPARTY.pub33,
        locale: Locale.Ja,
        createdAt: NOW - 60,
    })
    if (!built.ok) throw new Error("build failed")
    const enc = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
    if (!enc.ok) throw new Error("encode failed")
    return { docDraft: built.value, bytes: enc.value }
}

function contractPosts(relay: FakeRelay): string[] {
    return relay.posts.filter((p) => p.path === "/v1/contracts").map((p) => String(p.body.rawTx))
}

describe("sendContract (SPEC §8.2 「署名して送信」, §7.1)", () => {
    it("reserves, builds Tx1 on the reserved anchor and returns the verified relay answer", async () => {
        const relay = new FakeRelay({ now })
        const { docDraft, bytes } = reviewed()
        const stages: SendStage[] = []
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            onStage: (s) => stages.push(s),
            resend: noSleep,
        })
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(stages).toEqual(["reserve", "sign", "submit"])
        const raw = relay.txs.get(out.submitted.txid)
        expect(raw).toBeDefined()
        const tx = parseRawTx(raw as Uint8Array)
        if (!tx.ok) throw new Error("parse")
        // vin0 は予約したアンカーで、署名した Doc の META.anchor と同じ
        expect(txidInternalToHex((tx.value.inputs[0] as (typeof tx.value.inputs)[number]).prevTxid)).toBe(
            "01".repeat(32),
        )
        expect(txidInternalToHex(out.created.doc.meta.anchor.txid)).toBe("01".repeat(32))
        expect(out.submitted.local.submittedAt).toBe(NOW)
        expect(out.submitted.local.rawTx).toBe(contractPosts(relay)[0])
    })

    it("refuses to send when the signed Doc differs from the reviewed one", async () => {
        const relay = new FakeRelay({ now })
        const { docDraft } = reviewed()
        const other = reviewed()
        const changed: DocDraft = { ...docDraft, meta: { ...docDraft.meta, title: "changed after review" } }
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft: changed,
            reviewedDocBytes: other.bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(out.ok).toBe(false)
        if (out.ok) return
        expect(out.error.kind).toBe("mismatch")
        expect(contractPosts(relay)).toHaveLength(0)
    })

    it("resends only identical bytes after transient failures and locks the draft", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 503, { error: { code: "UPSTREAM", message: "down" } }, 3)
        const { docDraft, bytes } = reviewed()
        const first = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(first.ok).toBe(false)
        if (first.ok) return
        expect(first.error).toMatchObject({ kind: "submit", action: "RESEND_SAME_BYTES" })
        expect(isLocked(first.state)).toBe(true)
        const posted = contractPosts(relay)
        expect(posted).toHaveLength(3)
        expect(new Set(posted).size).toBe(1)

        // 利用者のやり直しは同じバイトをもう一度送る（新しく予約しない）
        const second = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: first.state,
            now,
            resend: noSleep,
        })
        expect(second.ok).toBe(true)
        expect(relay.reservations).toHaveLength(1)
        expect(new Set(contractPosts(relay)).size).toBe(1)
    })

    it("keeps the bytes after RATE_LIMITED / NO_FUNDS and unexpected answers", async () => {
        for (const [status, code] of [
            [429, "RATE_LIMITED"],
            [503, "NO_FUNDS"],
            [404, "NOT_FOUND"],
        ] as const) {
            const relay = new FakeRelay({ now })
            relay.queue("POST /v1/contracts", status, { error: { code, message: code } })
            const { docDraft, bytes } = reviewed()
            const out = await sendContract({
                relay: relay.client(),
                issuerPriv: ISSUER.priv,
                docDraft,
                reviewedDocBytes: bytes,
                state: INITIAL_SEND_STATE,
                now,
                resend: noSleep,
            })
            expect(out.ok).toBe(false)
            if (out.ok) continue
            expect(isLocked(out.state)).toBe(true)
            expect(contractPosts(relay)).toHaveLength(1)
        }
    })

    it("never shows an address when the relay answer fails verification", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 200, { txid: "ab".repeat(32), rawTx: "00", state: "SEEN" })
        const { docDraft, bytes } = reviewed()
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(out.ok).toBe(false)
        if (out.ok) return
        expect(out.error).toMatchObject({ kind: "submit", action: "STOP" })
        expect(isLocked(out.state)).toBe(true)
    })

    it("rebuilds with a new reservation once automatically after RESERVATION_INVALID", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 409, { error: { code: "RESERVATION_INVALID", message: "expired" } })
        const { docDraft, bytes } = reviewed()
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(out.ok).toBe(true)
        expect(relay.reservations).toHaveLength(2)
        const posted = contractPosts(relay)
        expect(posted).toHaveLength(2)
        expect(posted[0]).not.toBe(posted[1])
    })

    it("after BAD_SHAPE / SCRIPT_FAILED the next press rebuilds (new N/e/K, new reservation)", async () => {
        const relay = new FakeRelay({ now })
        relay.queue("POST /v1/contracts", 400, { error: { code: "SCRIPT_FAILED", message: "nope" } })
        const { docDraft, bytes } = reviewed()
        const first = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(first.ok).toBe(false)
        if (first.ok) return
        expect(first.error).toMatchObject({ kind: "submit", action: "REBUILD" })
        expect(first.state).toEqual(INITIAL_SEND_STATE)
        const second = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: first.state,
            now,
            resend: noSleep,
        })
        expect(second.ok).toBe(true)
        expect(relay.reservations).toHaveLength(2)
    })

    it("replaces a prepared but never-sent Tx1 whose reservation is about to expire", async () => {
        let t = NOW
        const relay = new FakeRelay({ now: () => t })
        relay.queue("POST /v1/contracts/reserve", 503, { error: { code: "NO_FUNDS", message: "empty" } })
        const { docDraft, bytes } = reviewed()
        const failed = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now: () => t,
            resend: noSleep,
        })
        expect(failed.ok).toBe(false)
        if (failed.ok) return
        expect(failed.error.kind).toBe("reserve")

        // 作ったが送っておらず、予約がもうすぐ切れる状態を手で用意する
        const okRun = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now: () => t,
            resend: noSleep,
        })
        expect(okRun.ok).toBe(true)
        if (!okRun.ok) return
        const stale = {
            created: okRun.created,
            reservationExpiresAt: t + RESERVATION_MARGIN_SECONDS - 1,
            attempted: false,
        }
        t += 1
        const again = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: stale,
            now: () => t,
            resend: noSleep,
        })
        expect(again.ok).toBe(true)
        expect(relay.reservations.length).toBe(2)
    })

    // WEB-8: リレーの expiresAt はリレーの時計。端末の時計が 10 分ずれていても、1 回の予約で契約を作る
    it("creates with exactly one reservation whatever the device clock skew (relay clock T, device T±600)", async () => {
        for (const skew of [600, 3600, -600]) {
            const relay = new FakeRelay({ now }) // リレーの時計で expiresAt = NOW + 600
            const device = () => NOW + skew
            const { docDraft, bytes } = reviewed()
            const out = await sendContract({
                relay: relay.client(),
                issuerPriv: ISSUER.priv,
                docDraft,
                reviewedDocBytes: bytes,
                state: INITIAL_SEND_STATE,
                now: device,
                resend: noSleep,
            })
            expect(out.ok).toBe(true)
            expect(relay.reservations).toHaveLength(1)
            expect(contractPosts(relay)).toHaveLength(1)
            expect(out.clockSkewSeconds).toBe(skew)
        }
    })

    it("reports no clock-skew hint for a device in sync", async () => {
        const relay = new FakeRelay({ now })
        const { docDraft, bytes } = reviewed()
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now,
            resend: noSleep,
        })
        expect(out.ok && out.clockSkewSeconds).toBeNull()
        expect(reservationClockSkew(NOW, NOW + 2, NOW + 1 + RESERVATION_TTL_SECONDS)).toBeNull()
        expect(reservationClockSkew(NOW + 900, NOW + 901, NOW + RESERVATION_TTL_SECONDS)).toBe(900)
        expect(reservationClockSkew(NOW - 900, NOW - 899, NOW + RESERVATION_TTL_SECONDS)).toBe(-899)
    })

    it("measures the reservation from the moment it was requested on the device clock", async () => {
        let t = NOW
        const relay = new FakeRelay({ now: () => NOW, reservationTtl: 0 }) // リレーの時計ではもう切れていても
        const { docDraft, bytes } = reviewed()
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now: () => t,
            resend: noSleep,
        })
        expect(out.ok).toBe(true)
        if (!out.ok) return
        expect(relay.reservations).toHaveLength(1)
        // 送っていない組み立ては、端末の時計の期限（要求 + 600 秒）が近づいたら作り直す
        const stale = { created: out.created, reservationExpiresAt: t + RESERVATION_TTL_SECONDS, attempted: false }
        t += RESERVATION_TTL_SECONDS - RESERVATION_MARGIN_SECONDS + 1
        const again = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: stale,
            now: () => t,
            resend: noSleep,
        })
        expect(again.ok).toBe(true)
        expect(relay.reservations).toHaveLength(2)
    })

    it("reserves again once only when the reservation really expired before the build (device slept)", async () => {
        let calls = 0
        // 時計を読むたびに 700 秒進む
        const sleepy = () => NOW + 700 * calls++
        const relay = new FakeRelay({ now })
        const { docDraft, bytes } = reviewed()
        const out = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft,
            reviewedDocBytes: bytes,
            state: INITIAL_SEND_STATE,
            now: sleepy,
            resend: noSleep,
        })
        expect(out.ok).toBe(false)
        if (out.ok) return
        expect(out.error).toMatchObject({ kind: "create", error: { code: "RESERVATION_EXPIRED" } })
        expect(relay.reservations).toHaveLength(2)
        expect(contractPosts(relay)).toHaveLength(0)
    })
})
