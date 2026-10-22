// relay_test.go の移植。モックのチェーンの上で中核の規則を確かめる

import { bytesEqual, publicKeyOf, serializeTxOut, toHex } from "@printhash/bsc"
import { JournalState } from "@printhash/db"
import { describe, expect, it } from "vitest"
import { fee, parseStrict, txidHex, validateContract, verifyInput } from "../src/index"
import { expectCode, Harness } from "./harness"
import { buildTx1, contractPayload, edit, markerScript, newParties, randPriv } from "./testkit"

describe("contracts", () => {
    it("funding preserves the client part", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        expect(res.anchor.satoshis).toBe(5000)
        expect(res.anchor.lockingScriptHex).toBe(toHex(h.key.lockScript))
        // 5000 sat のアンカーでは手数料を払えない大きさ
        const { raw } = h.contract(res, 600_000)
        const out = await h.submitContract("c1", res, raw)
        expect(out.state).toBe("SEEN")
        const signed = parseStrict(hexBytes(out.rawTx))
        const client = parseStrict(raw)
        expect(signed.txidHex).toBe(out.txid)
        expect(signed.inputs.length).toBeGreaterThanOrEqual(2)
        expect(signed.outputs.length).toBe(3)
        expect(bytesEqual(signed.inputs[0]!.prevTxid, client.inputs[0]!.prevTxid)).toBe(true)
        expect(signed.inputs[0]!.prevVout).toBe(client.inputs[0]!.prevVout)
        expect(signed.inputs[0]!.sequence).toBe(0xffffffff)
        for (let i = 0; i < 2; i++) {
            expect(bytesEqual(serializeTxOut(signed.outputs[i]!), serializeTxOut(client.outputs[i]!))).toBe(true)
        }
        expect(bytesEqual(signed.outputs[2]!.lockingScript, h.key.lockScript)).toBe(true)
        expect(signed.version).toBe(1)
        expect(signed.lockTime).toBe(0)
        const inSum = 5000 + 1_000_000 * (signed.inputs.length - 1)
        const outSum = signed.outputs.reduce((s, o) => s + o.satoshis, 0)
        const f = inSum - outSum
        const size = signed.raw.length
        expect(f).toBeGreaterThanOrEqual(fee(size, 10))
        expect(f).toBeLessThanOrEqual(fee(size, 10) + 1)
        expect(h.chain.hasTx(out.txid)).toBe(true)
        signed.inputs.forEach((_, i) => {
            verifyInput(signed, i, { satoshis: i === 0 ? 5000 : 1_000_000, lockingScript: h.key.lockScript })
        })
    })

    it("idempotency and conflict", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { p, raw } = h.contract(res, 2064)
        const first = await h.submitContract("c1", res, raw)
        const n = h.r.led.byTxid.size
        const again = await h.submitContract("c1", res, raw)
        expect(again.txid).toBe(first.txid)
        expect(again.rawTx).toBe(first.rawTx)
        expect(h.r.led.byTxid.size).toBe(n)
        // vout0 が同じで vout1 が違う → 既存の Tx を示す CONFLICT
        const other = edit(raw, (tx) => {
            tx.outputs[1]!.lockingScript = markerScript(newParties())
        })
        const e = await expectCode(h.submitContract("c1", res, other), "CONFLICT")
        expect(e.spendingTxid).toBe(first.txid)
        // 予約は使い終わっている
        const tx3 = buildTx1(res.anchor.txid, res.anchor.vout, contractPayload(p, 2064), markerScript(p))
        await expectCode(h.submitContract("c1", res, tx3), "RESERVATION_INVALID")
        // 再起動しても冪等キーの台帳は残る
        await h.reopen()
        const after = await h.r.submitContract({}, "c1", "whatever", raw)
        expect(after.txid).toBe(first.txid)
    })

    it("reservation rules", async () => {
        const h = await Harness.create()
        const r1 = h.reserve("c1")
        const r2 = h.reserve("c1")
        const { raw } = h.contract(r2, 2064)
        await expectCode(h.submitContract("c1", r1, raw), "RESERVATION_INVALID")
        await expectCode(h.r.submitContract({}, "c1", "nope", raw), "RESERVATION_INVALID")
        h.reserve("c1")
        await expectCode(() => h.r.reserve("c1"), "RATE_LIMITED")
        h.r.reserve("c2")
        // 600 秒で期限切れ。アンカーが戻り、予約は無効になる
        h.clock.advance(601_000)
        await expectCode(h.submitContract("c1", r2, raw), "RESERVATION_INVALID")
        h.r.reserve("c1")
        for (let i = 0; i < 10; i++) {
            try {
                h.r.reserve(`d${i}`)
            } catch (e) {
                await expectCode(() => {
                    throw e
                }, "NO_FUNDS")
                return
            }
        }
        throw new Error("anchor pool never ran dry")
    })

    it("reservations survive a restart", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        await h.reopen()
        expect(h.r.reservationCount()).toBe(1)
        const out = await h.submitContract("c1", res, raw)
        expect(out.state).toBe("SEEN")
    })
})

describe("responses", () => {
    it("flow, idempotency and conflict", async () => {
        const h = await Harness.create()
        const { p, tx1, txid1 } = await h.createContract("c1")
        const accept = h.response(tx1, p.markC)
        const out = await h.r.submitResponse({}, "c2", accept)
        const signed = parseStrict(hexBytes(out.rawTx))
        const client = parseStrict(accept)
        expect(bytesEqual(signed.inputs[0]!.unlockingScript, client.inputs[0]!.unlockingScript)).toBe(true)
        expect(bytesEqual(serializeTxOut(signed.outputs[0]!), serializeTxOut(client.outputs[0]!))).toBe(true)
        expect(signed.inputs.length).toBeGreaterThanOrEqual(2)
        const again = await h.r.submitResponse({}, "c2", accept)
        expect(again.txid).toBe(out.txid)
        const cancel = h.response(tx1, p.markI)
        const e = await expectCode(h.r.submitResponse({}, "c1", cancel), "CONFLICT")
        expect(e.spendingTxid).toBe(out.txid)
        const sp = await h.r.reader.spent({}, txid1, 1, null)
        expect(sp).toEqual({ spent: true, txid: out.txid, vin: 0, status: "unconfirmed" })
    })

    it("rejections", async () => {
        const h = await Harness.create()
        const { p, tx1, txid1 } = await h.createContract("c1")
        await expectCode(h.r.submitResponse({}, "c2", h.response(tx1, randPriv())), "SCRIPT_FAILED")
        const q = newParties()
        const ghost = buildTx1(`ab${txid1.slice(2)}`, 0, contractPayload(q, 2064), markerScript(q))
        await expectCode(h.r.submitResponse({}, "c2", h.response(ghost, q.markC)), "NOT_FOUND")
        const mut = edit(h.response(tx1, p.markC), (tx) => {
            tx.lockTime = 1
        })
        await expectCode(h.r.submitResponse({}, "c2", mut), "BAD_SHAPE")
        for (const e of h.r.led.byTxid.values()) expect(e.rec.kind).not.toBe("response")
    })

    it("refuses to fund a parent the relay did not sponsor", async () => {
        const h = await Harness.create()
        const p = newParties()
        const u = [...h.r.avail.values()].find((x) => !x.anchor)!
        const other = randPriv()
        const unlock = new Uint8Array([0x47, ...new Uint8Array(0x47).fill(0x30), 0x21, ...publicKeyOf(other)])
        const tx1 = edit(buildTx1(u.txid, u.vout, contractPayload(p, 2064), markerScript(p)), (tx) => {
            tx.inputs[0]!.unlockingScript = unlock
        })
        h.r.db.putRawCache(txidHex(tx1), tx1)
        await expectCode(h.r.submitResponse({}, "c", h.response(tx1, p.markC)), "BAD_SHAPE")
    })

    it("external spender conflict", async () => {
        const h = await Harness.create()
        const { p, tx1 } = await h.createContract("c1")
        // 別の誰かが DECLINE を直接放送する（持参人払いの Tx2）
        const decline = h.response(tx1, p.markC)
        h.chain.submit(decline)
        const accept = h.response(tx1, p.markC)
        const e = await expectCode(h.r.submitResponse({}, "c2", accept), "CONFLICT")
        expect(e.spendingTxid).toBe(txidHex(decline))
        const out = await h.r.submitResponse({}, "c2", decline)
        expect(out.txid).toBe(txidHex(decline))
    })
})

describe("broadcast state machine", () => {
    it("timeout then retry with the same bytes", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        h.chain.inject("timeout")
        await expectCode(h.submitContract("c1", res, raw), "BROADCAST_FAILED")
        const txid = [...h.r.led.byTxid.values()].find((e) => e.rec.kind === "contract")!.rec.txid
        expect(h.state(txid)).toBe(JournalState.Submitted)
        expect(h.chain.hasTx(txid)).toBe(false)
        const out = await h.submitContract("c1", res, raw)
        expect(out.txid).toBe(txid)
        expect(h.chain.hasTx(txid)).toBe(true)
        expect(h.state(txid)).toBe(JournalState.Seen)
    })

    it("SUBMITTED injection; change enters the pool only after SEEN", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        h.chain.inject("submitted")
        const out = await h.submitContract("c1", res, raw)
        expect(out.state).toBe("SUBMITTED")
        const change = `${out.txid}:2`
        expect(h.r.avail.has(change)).toBe(false)
        await h.r.reconcileOnce()
        expect(h.state(out.txid)).toBe(JournalState.Seen)
        if (parseStrict(hexBytes(out.rawTx)).outputs.length === 3) expect(h.r.avail.has(change)).toBe(true)
        h.chain.mineBlock()
        h.clock.advance(1000)
        await h.r.reconcileOnce()
        expect(h.state(out.txid)).toBe(JournalState.Mined)
    })

    it("conflict injection fails the tx, scrubs the rawTx and releases the anchor", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        h.chain.inject("conflict")
        const e = await expectCode(h.submitContract("c1", res, raw), "CONFLICT")
        expect(e.spendingTxid).toMatch(/^[0-9a-f]{64}$/)
        const anchorOp = `${res.anchor.txid}:${res.anchor.vout}`
        const entry = [...h.r.led.byTxid.values()].find((x) => x.rec.kind === "contract")!
        const txid = entry.rec.txid
        expect(h.state(txid)).toBe(JournalState.Conflict)
        await h.r.reconcileOnce()
        expect(h.r.journalState(txid)).toBeNull()
        const rows = h.sql.exec("SELECT COUNT(*) AS n FROM journal WHERE txid = ?", txid).toArray()
        expect(rows[0]!.n).toBe(0)
        expect(h.r.avail.has(anchorOp)).toBe(true)
    })

    it("a SIGNED entry is recovered after a crash", async () => {
        const h = await Harness.create()
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        const ct = validateContract(raw, h.cfg.maxPayloadBytes)
        // 資金追加・署名・記録まで行い、送信の前に「落ちる」
        const fundSignJournal = (
            h.r as unknown as {
                fundSignJournal: (fr: unknown) => { rec: { txid: string; reservedInputs: { outpoint: string }[] } }
            }
        ).fundSignJournal.bind(h.r)
        const rv = (h.r as unknown as { resv: Map<string, unknown> }).resv.get(res.reservationId)
        const e = fundSignJournal({
            kind: "contract",
            tx: { ...ct.tx, inputs: ct.tx.inputs.slice(), outputs: ct.tx.outputs.slice() },
            owned: [(rv as { anchor: unknown }).anchor],
            foreign: new Map(),
            parentDepth: 0,
            client: "",
            idemKey: ct.idemKey,
            clientPartHash: ct.clientPartHash,
            resv: rv,
        })
        const txid = e.rec.txid
        const spentBefore = h.r.spentToday()
        expect(spentBefore).toBeGreaterThan(0)
        await h.reopen()
        expect(h.state(txid)).toBe(JournalState.Signed)
        expect(h.r.spentToday()).toBe(spentBefore)
        for (const i of e.rec.reservedInputs) expect(h.r.avail.has(i.outpoint)).toBe(false)
        await h.r.reconcileOnce()
        expect(h.state(txid)).toBe(JournalState.Seen)
        expect(h.chain.hasTx(txid)).toBe(true)
    })

    it("re-sends an unknown result to WoC after 120 s", async () => {
        const h = await Harness.create({ timing: { wocResendAfterMs: 120_000 } })
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        h.chain.inject("timeout")
        await expectCode(h.submitContract("c1", res, raw), "BROADCAST_FAILED")
        await h.reopen()
        const txid = [...h.r.led.byTxid.values()].find((x) => x.rec.kind === "contract")!.rec.txid
        h.clock.advance(60_000)
        await h.r.reconcileOnce()
        expect(h.chain.hasTx(txid)).toBe(false)
        h.clock.advance(61_000)
        await h.r.reconcileOnce()
        expect(h.chain.hasTx(txid)).toBe(true)
        await h.r.reconcileOnce()
        expect(h.state(txid)).toBe(JournalState.Seen)
    })

    it("ledger spent fallback; a different upstream spender fails the ledger tx", async () => {
        const h = await Harness.create()
        const { p, tx1, txid1 } = await h.createContract("c1")
        const accept = h.response(tx1, p.markC)
        h.chain.inject("timeout")
        await expectCode(h.r.submitResponse({}, "c2", accept), "BROADCAST_FAILED")
        const sp = await h.r.reader.spent({}, txid1, 1, null)
        expect(sp.spent).toBe(true)
        expect(sp.status).toBe("unconfirmed")
        const ledgerTxid = sp.txid!
        const decline = h.response(tx1, p.markC)
        h.chain.submit(decline)
        const sp2 = await h.r.reader.spent({}, txid1, 1, null)
        expect(sp2.txid).toBe(txidHex(decline))
        expect(h.state(ledgerTxid)).toBe(JournalState.Failed)
    })
})

describe("limits", () => {
    it("daily spend cap", async () => {
        const h = await Harness.create({ config: { dailySpendCapSat: 40 } })
        const res = h.reserve("c1")
        const { raw } = h.contract(res, 2064)
        await h.submitContract("c1", res, raw)
        const spent = h.r.spentToday()
        expect(spent).toBeGreaterThan(0)
        expect(spent).toBeLessThanOrEqual(40)
        const res2 = h.reserve("c1")
        const big = h.contract(res2, 600_000)
        await expectCode(h.submitContract("c1", res2, big.raw), "NO_FUNDS")
        expect(h.r.reservationCount()).toBe(1)
        await h.reopen()
        expect(h.r.spentToday()).toBe(spent)
    })

    it("funded-bytes quota per client", async () => {
        const h = await Harness.create()
        for (let i = 0; i < 3; i++) {
            const res = h.reserve("big")
            const { raw } = h.contract(res, 800_000)
            if (i < 2) await h.submitContract("big", res, raw)
            else await expectCode(h.submitContract("big", res, raw), "RATE_LIMITED")
        }
    })

    it("unconfirmed depth limit", async () => {
        const h = await Harness.create({ config: { maxUnconfirmedDepth: 1 } })
        const { p, tx1 } = await h.createContract("c1")
        const tx2 = h.response(tx1, p.markC)
        await expectCode(h.r.submitResponse({}, "c2", tx2), "NO_FUNDS")
        h.chain.mineBlock()
        await h.r.reconcileOnce()
        await h.r.submitResponse({}, "c2", tx2)
    })
})

describe("pool", () => {
    it("fan-out and failure cascade", async () => {
        const h = await Harness.create()
        const res = await h.r.fanout({}, 3, 2)
        expect(res.state).toBe(JournalState.Seen)
        expect(res.anchors).toBe(3)
        expect(res.funding).toBe(2)
        const fe = h.r.led.byTxid.get(res.txid)!
        expect(fe.rec.changeOutpoints.filter((op) => h.r.avail.has(op)).length).toBe(6)
        expect(fe.rec.spendSat).toBe(fe.rec.feeSat)
        const anchorFromFanout = fe.rec.changeOutpoints.find((op) => h.r.avail.get(op)?.anchor)!
        for (const [op, u] of h.r.avail) if (u.anchor && op !== anchorFromFanout) h.r.avail.delete(op)
        const r = h.reserve("c1")
        expect(r.anchor.txid).toBe(res.txid)
        const { raw } = h.contract(r, 2064)
        const out = await h.submitContract("c1", r, raw)
        h.r.failEntry(fe, "test")
        expect(h.state(out.txid)).toBe(JournalState.Failed)
        for (const op of fe.rec.changeOutpoints) expect(h.r.avail.has(op)).toBe(false)
    })

    it("health", async () => {
        const h = await Harness.create()
        expect(h.r.health()).toEqual({
            network: "mock",
            sponsorAddress: h.key.address,
            balanceSat: 4 * 5000 + 4 * 1_000_000,
            feeSatPerKb: 10,
            maxPayloadBytes: 1_048_576,
            maxResponsePayloadBytes: 262_144,
        })
    })

    it("automatic fan-out when the pool is low", async () => {
        const h = await Harness.create({ config: { anchorPoolMin: 6, poolMinUtxos: 6 }, loops: true })
        await h.r.reconcileOnce()
        await h.r.idle()
        const [a, f] = h.r.poolCounts()
        expect(a).toBeGreaterThanOrEqual(6)
        expect(f).toBeGreaterThanOrEqual(6)
        expect([...h.r.led.byTxid.values()].some((e) => e.rec.kind === "fanout")).toBe(true)
    })
})

function hexBytes(s: string): Uint8Array {
    const out = new Uint8Array(s.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return out
}
