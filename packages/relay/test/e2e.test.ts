// e2e_test.go の移植。Hono のアプリを HTTP の形で叩き、モックのチェーンで作成から採掘までを通す

import {
    bytesEqual,
    concatBytes,
    createContract,
    determineStatus,
    publicKeyOf,
    RelayClient,
    ResponseType,
    respond,
    respondContextFromStatus,
    serializeTxOut,
    sha256d,
    submitContract,
    submitResponse,
} from "@printhash/bsc"
import { memoryLogger } from "@printhash/log"
import { describe, expect, it } from "vitest"
import { DEFAULT_LIMITS, displayTxid, internalTxid, parseStrict, readPerMinuteFor } from "../src/index"
import { Harness, hex } from "./harness"
import { counterpartyFills, sampleDraft } from "./sample-doc"
import { buildTx1, buildTx2, contractPayload, markerScript, newParties, randPriv, responsePayload } from "./testkit"

const toHexStr = (b: Uint8Array) => Buffer.from(b).toString("hex")

async function call(
    h: Harness,
    method: string,
    path: string,
    body?: unknown,
    ip = "198.51.100.7",
): Promise<{ status: number; json: Record<string, unknown>; headers: Headers }> {
    const init: RequestInit = { method, headers: { "CF-Connecting-IP": ip } }
    if (body !== undefined) {
        init.body = typeof body === "string" ? body : JSON.stringify(body)
        init.headers = { "CF-Connecting-IP": ip, "Content-Type": "application/json" }
    }
    const res = await h.rt.app.request(`http://relay${path}`, init)
    const text = await res.text()
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {}, headers: res.headers }
}

function errOf(j: Record<string, unknown>): { code: string; message: string; spendingTxid?: string } {
    return j.error as { code: string; message: string; spendingTxid?: string }
}

describe("mock network over HTTP", () => {
    it("reserve → contract → ACCEPT → mined, with proofs and headers", async () => {
        const h = await Harness.create()
        const health = await call(h, "GET", "/v1/health")
        expect(health.status).toBe(200)
        expect(health.json.network).toBe("mock")
        expect(health.headers.get("Cache-Control")).toBe("no-store")

        const res = await call(h, "POST", "/v1/contracts/reserve")
        expect(res.status).toBe(200)
        const anchor = res.json.anchor as { txid: string; vout: number; satoshis: number }
        expect(res.json.expiresAt as number).toBeGreaterThan(h.clock.now() / 1000)
        expect(anchor.satoshis).toBe(5000)

        const p = newParties()
        const tx1 = buildTx1(anchor.txid, anchor.vout, contractPayload(p, 4096 + 16), markerScript(p))
        const c1 = await call(h, "POST", "/v1/contracts", {
            reservationId: res.json.reservationId,
            rawTx: toHexStr(tx1),
        })
        expect(c1.status).toBe(200)
        expect(["SEEN", "SUBMITTED"]).toContain(c1.json.state)
        // クライアントによる POST 応答の検証（SPEC §7.1）
        const signed1 = parseStrict(hex(c1.json.rawTx as string))
        expect(signed1.txidHex).toBe(c1.json.txid)
        const client1 = parseStrict(tx1)
        expect(bytesEqual(signed1.inputs[0]!.prevTxid, client1.inputs[0]!.prevTxid)).toBe(true)
        for (let i = 0; i < 2; i++)
            expect(bytesEqual(serializeTxOut(signed1.outputs[i]!), serializeTxOut(client1.outputs[i]!))).toBe(true)
        const txid1 = c1.json.txid as string

        const hx = await call(h, "GET", `/v1/tx/${txid1.toUpperCase()}/hex`)
        expect(hx.status).toBe(200)
        expect(hx.json.hex).toBe(c1.json.rawTx)
        let sp = await call(h, "GET", `/v1/tx/${txid1}/out/1/spent`)
        expect(sp.json).toEqual({ spent: false })
        expect(sp.headers.get("Cache-Control")).toBe("no-store")

        const tx2 = buildTx2(signed1.raw, p.markC, responsePayload(signed1.txid, 2048 + 16))
        const r2 = await call(h, "POST", "/v1/responses", { rawTx: toHexStr(tx2) })
        expect(r2.status).toBe(200)
        const txid2 = r2.json.txid as string

        const cancel = buildTx2(signed1.raw, p.markI, responsePayload(signed1.txid, 2048 + 16))
        const ce = await call(h, "POST", "/v1/responses", { rawTx: toHexStr(cancel) })
        expect(ce.status).toBe(409)
        expect(errOf(ce.json).code).toBe("CONFLICT")
        expect(errOf(ce.json).spendingTxid).toBe(txid2)

        sp = await call(h, "GET", `/v1/tx/${txid1}/out/1/spent`)
        expect(sp.json).toEqual({ spent: true, txid: txid2, vin: 0, status: "unconfirmed" })
        let st = await call(h, "GET", `/v1/tx/${txid2}/status`)
        expect(st.json).toEqual({ confirmations: 0 })
        const pe = await call(h, "GET", `/v1/tx/${txid2}/proof`)
        expect(pe.status).toBe(404)
        expect(errOf(pe.json).code).toBe("NOT_FOUND")

        h.chain.mineBlock()
        const proof = await call(h, "GET", `/v1/tx/${txid2}/proof`)
        expect(proof.status).toBe(200)
        const pj = proof.json as { index: number; txOrId: string; target: string; nodes: string[] }
        expect(pj.txOrId).toBe(txid2)
        let cur = internalTxid(pj.txOrId)
        pj.nodes.forEach((n, i) => {
            const right = Math.floor(pj.index / 2 ** i) % 2 === 1
            const sib = n === "*" ? cur : internalTxid(n)
            if (n === "*") expect(right).toBe(false)
            cur = sha256d(right ? concatBytes(sib, cur) : concatBytes(cur, sib))
        })
        const h0 = await call(h, "GET", `/v1/header/${pj.target}`)
        expect(h0.status).toBe(200)
        const raw0 = hex(h0.json.raw as string)
        expect(raw0.length).toBe(80)
        expect(displayTxid(sha256d(raw0))).toBe(pj.target)
        expect(bytesEqual(raw0.subarray(36, 68), cur)).toBe(true)
        expect(h0.json.nextblockhash).toBeNull()
        // 未承認の status は 15 秒キャッシュする
        h.clock.advance(16_000)
        st = await call(h, "GET", `/v1/tx/${txid2}/status`)
        expect(st.json.confirmations).toBe(1)
        expect(st.json.blockHash).toBe(pj.target)

        h.chain.mineBlock()
        const tip = await call(h, "GET", "/v1/chain/tip")
        expect(tip.headers.get("Cache-Control")).toBe("no-store")
        const h1 = await call(h, "GET", `/v1/header/height/${(h0.json.height as number) + 1}`)
        expect(h1.status).toBe(200)
        const raw1 = hex(h1.json.raw as string)
        expect(bytesEqual(raw1.subarray(4, 36), internalTxid(h0.json.hash as string))).toBe(true)
        h.clock.advance(16_000)
        const h0again = await call(h, "GET", `/v1/header/${h0.json.hash}`)
        expect(h0again.json.nextblockhash).toBe(h1.json.hash)

        h.clock.advance(31_000)
        sp = await call(h, "GET", `/v1/tx/${txid1}/out/1/spent`)
        expect(sp.json.status).toBe("confirmed")
        await h.r.reconcileOnce()
        expect(h.r.journalState(txid1)).toBe("MINED")
        expect(h.r.journalState(txid2)).toBe("MINED")
    })

    it("real @printhash/bsc flows: create, ACCEPT, second ACCEPT refused, EXECUTED", async () => {
        const h = await Harness.create()
        const relay = new RelayClient({
            baseUrl: "http://relay",
            fetch: async (url, init) => {
                const r = await h.rt.app.request(url, {
                    ...(init as RequestInit),
                    headers: { ...(init.headers as Record<string, string>), "CF-Connecting-IP": "203.0.113.5" },
                })
                return { status: r.status, text: () => r.text() }
            },
        })
        const issuer = randPriv()
        const counterparty = randPriv()
        const nowSec = Math.floor(Date.now() / 1000)
        const reservation = await relay.reserve()
        if (!reservation.ok) throw new Error(reservation.error.message)
        const created = await createContract({
            issuerPriv: issuer,
            doc: sampleDraft(publicKeyOf(issuer), publicKeyOf(counterparty), nowSec),
            reservation: reservation.value,
        })
        if (!created.ok) throw new Error(created.error.message)
        const sub = await submitContract(relay, created.value)
        if (!sub.ok) throw new Error(sub.error.message)
        const txid1 = sub.value.txid
        const cpView = await determineStatus({ id: txid1, priv: counterparty, chain: relay, network: "mock" })
        expect(cpView.status).toBe("PENDING")
        const ctx = respondContextFromStatus(cpView)
        if (ctx === null) throw new Error("no respond context")
        const prepared = await respond({
            priv: counterparty,
            ...ctx,
            type: ResponseType.Accept,
            signedAt: nowSec,
            fills: counterpartyFills,
            chain: relay,
        })
        if (!prepared.ok) throw new Error(prepared.error.message)
        const sent = await submitResponse(relay, prepared.value)
        if (!sent.ok) throw new Error(sent.error.message)
        const again = await respond({
            priv: counterparty,
            ...ctx,
            type: ResponseType.Accept,
            signedAt: nowSec,
            fills: counterpartyFills,
            chain: relay,
        })
        expect(again.ok).toBe(false)
        if (!again.ok) expect(again.error.code).toBe("ALREADY_SPENT")
        h.chain.mineBlock()
        h.clock.advance(60_000)
        const done = await determineStatus({ id: txid1, priv: issuer, chain: relay, network: "mock" })
        expect(done.status).toBe("EXECUTED")
        expect(done.tx2?.confirmations).toBeGreaterThanOrEqual(1)
        expect(done.tx2?.inclusion).toBe("MOCK")
    })

    it("error contract", async () => {
        const h = await Harness.create()
        const a64 = "a".repeat(64)
        const cases: [string, string, unknown, number, string][] = [
            ["GET", "/v1/tx/xyz/hex", undefined, 400, "BAD_SHAPE"],
            ["GET", `/v1/tx/${"g".repeat(64)}/status`, undefined, 400, "BAD_SHAPE"],
            ["GET", `/v1/tx/${a64}/out/-1/spent`, undefined, 400, "BAD_SHAPE"],
            ["GET", `/v1/tx/${a64}/out/4294967296/spent`, undefined, 400, "BAD_SHAPE"],
            ["GET", "/v1/header/height/abc", undefined, 400, "BAD_SHAPE"],
            ["GET", `/v1/tx/${a64}/hex`, undefined, 404, "NOT_FOUND"],
            ["GET", "/v1/nope", undefined, 404, "NOT_FOUND"],
            ["GET", "/v1/contracts", undefined, 404, "NOT_FOUND"],
            ["POST", "/v1/contracts", { rawTx: "00" }, 400, "BAD_SHAPE"],
            ["POST", "/v1/contracts", { reservationId: "x", rawTx: "zz" }, 400, "BAD_SHAPE"],
            ["POST", "/v1/contracts", "[1]", 400, "BAD_SHAPE"],
            ["POST", "/v1/responses", { rawTx: 1 }, 400, "BAD_SHAPE"],
            ["POST", "/v1/responses", { rawTx: "0100000000" }, 400, "BAD_SHAPE"],
            ["POST", "/v1/mock/inject", { next: "explode" }, 400, "BAD_SHAPE"],
        ]
        for (const [method, path, body, status, code] of cases) {
            const r = await call(h, method, path, body)
            expect([method, path, r.status, errOf(r.json).code]).toEqual([method, path, status, code])
            expect(errOf(r.json).message).not.toBe("")
            expect(r.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
            expect(r.headers.get("Cache-Control")).toBe("no-store")
            expect(r.headers.get("X-Content-Type-Options")).toBe("nosniff")
        }
        const big = `{"rawTx":"${"00".repeat(1_400_000)}"}`
        const r = await call(h, "POST", "/v1/responses", big)
        expect(r.status).toBe(400)
        expect(errOf(r.json).code).toBe("TOO_LARGE")
        const ok = await call(h, "POST", "/v1/mock/inject", { next: "submitted" })
        expect(ok.status).toBe(200)
        expect(ok.json).toEqual({ ok: true, next: "submitted" })
    })

    it("injections: submitted, conflict, timeout and identical resend", async () => {
        const h = await Harness.create()
        const submit = async (): Promise<{ status: number; json: Record<string, unknown>; body: unknown }> => {
            const res = await call(h, "POST", "/v1/contracts/reserve")
            const anchor = res.json.anchor as { txid: string; vout: number }
            const p = newParties()
            const tx1 = buildTx1(anchor.txid, anchor.vout, contractPayload(p, 2064), markerScript(p))
            const body = { reservationId: res.json.reservationId, rawTx: toHexStr(tx1) }
            const r = await call(h, "POST", "/v1/contracts", body)
            return { ...r, body }
        }
        expect((await call(h, "POST", "/v1/mock/inject", { next: "submitted" })).status).toBe(200)
        let r = await submit()
        expect(r.status).toBe(200)
        expect(r.json.state).toBe("SUBMITTED")
        await call(h, "POST", "/v1/mock/inject", { next: "conflict" })
        r = await submit()
        expect(r.status).toBe(409)
        expect(errOf(r.json).code).toBe("CONFLICT")
        expect(errOf(r.json).spendingTxid).toMatch(/^[0-9a-f]{64}$/)
        await call(h, "POST", "/v1/mock/inject", { next: "timeout" })
        r = await submit()
        expect(r.status).toBe(502)
        expect(errOf(r.json).code).toBe("BROADCAST_FAILED")
        expect(errOf(r.json).message).toContain("unknown")
        const again = await call(h, "POST", "/v1/contracts", r.body)
        expect(again.status).toBe(200)
        expect(again.json.state).toBe("SEEN")
    })

    it("DECLINE and CANCEL after ACCEPT are 409", async () => {
        const h = await Harness.create()
        const { p, tx1 } = await h.createContract("c1")
        const accept = await call(h, "POST", "/v1/responses", { rawTx: toHexStr(h.response(tx1, p.markC)) })
        expect(accept.status).toBe(200)
        for (const mark of [p.markC, p.markI]) {
            const r = await call(h, "POST", "/v1/responses", { rawTx: toHexStr(h.response(tx1, mark)) })
            expect(r.status).toBe(409)
            expect(errOf(r.json).spendingTxid).toBe(accept.json.txid)
        }
    })

    it("rate limits and log privacy", async () => {
        const { logger, records } = memoryLogger()
        const h = await Harness.create({ config: { anchorPoolMin: 20 }, logger })
        const statuses: Record<number, number> = {}
        for (let i = 0; i < 21; i++) {
            const r = await call(h, "POST", "/v1/contracts", { reservationId: "x", rawTx: "00" }, "127.0.0.1")
            statuses[r.status] = (statuses[r.status] ?? 0) + 1
        }
        expect(statuses).toEqual({ 400: 20, 429: 1 })
        const rr = await call(h, "POST", "/v1/contracts/reserve", undefined, "127.0.0.1")
        expect(rr.status).toBe(429)
        expect(errOf(rr.json).code).toBe("RATE_LIMITED")
        expect((await call(h, "POST", "/v1/responses", { rawTx: "00" }, "127.0.0.1")).status).toBe(400)
        // IPv6 は /64 でまとめる
        for (let i = 0; i < 40; i++) await call(h, "POST", "/v1/responses", { rawTx: "00" }, `2001:db8::${i + 1}`)
        expect((await call(h, "POST", "/v1/responses", { rawTx: "00" }, "2001:db8::ffff")).status).toBe(429)
        expect((await call(h, "POST", "/v1/responses", { rawTx: "00" }, "2001:db8:0:1::1")).status).toBe(400)
        const secret = "be".repeat(400)
        await call(h, "POST", "/v1/responses", { rawTx: secret }, "127.0.0.1")
        const logs = JSON.stringify(records)
        expect(logs).not.toContain(secret)
        expect(logs).not.toContain("127.0.0.1")
        expect(logs).not.toContain("2001:db8")
        expect(records.some((r) => r.msg === "http" && r.route === "POST /v1/responses")).toBe(true)
    })

    it("read quota per client", async () => {
        expect(readPerMinuteFor(3)).toBe(60)
        const h = await Harness.create({ limits: { ...DEFAULT_LIMITS, readPerMinute: readPerMinuteFor(3) } })
        const id = (i: number) => (0xbe000000 + i).toString(16).padStart(64, "0")
        for (let i = 0; i < 60; i++) {
            const r = await call(h, "GET", `/v1/tx/${id(i)}/hex`, undefined, "198.51.100.1")
            expect(r.status).toBe(404)
        }
        const over = await call(h, "GET", `/v1/tx/${id(60)}/status`, undefined, "198.51.100.1")
        expect(over.status).toBe(429)
        expect(errOf(over.json).code).toBe("RATE_LIMITED")
        expect((await call(h, "GET", `/v1/tx/${id(0)}/hex`, undefined, "198.51.100.1")).status).toBe(404)
        expect((await call(h, "GET", `/v1/tx/${id(61)}/hex`, undefined, "198.51.100.2")).status).toBe(404)
        h.clock.advance(60_000)
        expect((await call(h, "GET", `/v1/tx/${id(62)}/hex`, undefined, "198.51.100.1")).status).toBe(404)
        for (let i = 0; i < 5; i++)
            expect((await call(h, "GET", "/v1/health", undefined, "198.51.100.1")).status).toBe(200)
    })
})
