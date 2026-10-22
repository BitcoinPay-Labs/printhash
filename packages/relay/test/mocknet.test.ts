// mocknet_test.go の移植と、SQLite への永続化・アラームの動きの確認

import { concatBytes, encodeDataOutputScript, serializeTx, sha256d } from "@printhash/bsc"
import { nullLogger } from "@printhash/log"
import { describe, expect, it } from "vitest"
import {
    compactTarget,
    createRuntime,
    displayTxid,
    hashToBig,
    IDLE_AFTER_MS,
    internalTxid,
    MOCK_WOC_BASE,
    merkleRoot,
    mockFetcher,
    REGTEST_BITS,
    systemRandom,
    tscNodes,
} from "../src/index"
import { Harness, memSql, testConfig } from "./harness"
import { rand } from "./testkit"

describe("mock chain", () => {
    it("headers are mined at regtest difficulty and linked", async () => {
        const h = await Harness.create()
        h.chain.mineBlock()
        const db = h.chain.store
        const n = db.mockBlockCount()
        expect(n).toBe(3)
        let prev: Uint8Array = new Uint8Array(32)
        for (let i = 0; i < n; i++) {
            const b = db.mockBlockAt(i)!
            expect(b.header.length).toBe(80)
            const hash = sha256d(b.header)
            expect(displayTxid(hash)).toBe(b.hash)
            expect(hashToBig(hash) <= compactTarget(REGTEST_BITS)).toBe(true)
            expect(Buffer.from(b.header.subarray(72, 76)).readUInt32LE()).toBe(0x207fffff)
            expect(Buffer.from(b.header.subarray(4, 36)).equals(Buffer.from(prev))).toBe(true)
            expect(displayTxid(b.header.subarray(36, 68))).toBe(b.merkle)
            prev = hash
        }
    })

    it("TSC nodes fold to the Merkle root", () => {
        for (const count of [1, 2, 3, 5, 8, 13]) {
            const ids = Array.from({ length: count }, () => rand(32))
            const root = merkleRoot(ids)
            for (let index = 0; index < count; index++) {
                let cur = ids[index]!
                tscNodes(ids, index).forEach((node, i) => {
                    const right = (index >> i) & 1
                    const sib = node === "*" ? cur : internalTxid(node)
                    cur = sha256d(right ? concatBytes(sib, cur) : concatBytes(cur, sib))
                })
                expect(Buffer.from(cur).equals(Buffer.from(root))).toBe(true)
            }
        }
    })

    it("WoC shapes, unspent listing and spent index", async () => {
        const h = await Harness.create()
        const f = mockFetcher(h.chain, h.clock.now)
        const get = async (p: string) => {
            const r = await f(new Request(MOCK_WOC_BASE + p))
            return { status: r.status, text: await r.text() }
        }
        const un = JSON.parse((await get(`/address/${h.key.address}/unspent/all`)).text)
        expect(un.error).toBe("")
        expect(un.result.length).toBe(8)
        const first = un.result[0]
        expect(first.isSpentInMempoolTx).toBe(false)
        expect(first.height).toBe(1)
        expect((await get(`/tx/${first.tx_hash}/${first.tx_pos}/spent`)).status).toBe(404)
        expect((await get(`/tx/${first.tx_hash}/99/spent`)).status).toBe(400)
        expect((await get(`/tx/${"0".repeat(64)}/hex`)).status).toBe(404)
        const { txid1 } = await h.createContract("c1")
        expect((await get(`/tx/${txid1}/1/spent`)).status).toBe(404)
        const spentAnchor = JSON.parse(
            (await get(`/tx/${txid1}/0/spent`).then(() => get(`/address/${h.key.address}/unspent/all`))).text,
        )
        expect(spentAnchor.result.some((x: { isSpentInMempoolTx: boolean }) => x.isSpentInMempoolTx)).toBe(true)
        const tip = JSON.parse((await get("/chain/info")).text)
        expect(tip.blocks).toBe(1)
        const st = JSON.parse((await get(`/tx/hash/${txid1}`)).text)
        expect(st.confirmations).toBeUndefined()
        expect((await get(`/tx/${txid1}/proof/tsc`)).text.trim()).toBe("null")
        h.chain.mineBlock()
        const st2 = JSON.parse((await get(`/tx/hash/${txid1}`)).text)
        expect(st2.confirmations).toBe(1)
        expect(st2.blockheight).toBe(2)
        const hdr = JSON.parse((await get("/block/2/header")).text)
        expect(hdr.bits).toBe("207fffff")
        expect(hdr.previousblockhash).toBe(h.chain.store.mockBlockAt(1)!.hash)
        expect(hdr.nextblockhash).toBeUndefined()
    })

    it("mempool rules: missing inputs, double spend, below-out and bad scripts", async () => {
        const h = await Harness.create()
        const u = [...h.r.avail.values()].find((x) => !x.anchor)!
        const spend = (unlock: Uint8Array, value: number) =>
            serializeTx({
                version: 1,
                inputs: [
                    { prevTxid: internalTxid(u.txid), prevVout: u.vout, unlockingScript: unlock, sequence: 0xffffffff },
                ],
                outputs: [{ satoshis: value, lockingScript: encodeDataOutputScript(rand(10)) }],
                lockTime: 0,
            })
        expect(() => h.chain.submit(spend(new Uint8Array(0), 1))).toThrow(/mandatory-script-verify-flag-failed/)
        const missing = serializeTx({
            version: 1,
            inputs: [{ prevTxid: rand(32), prevVout: 0, unlockingScript: new Uint8Array(0), sequence: 0xffffffff }],
            outputs: [{ satoshis: 0, lockingScript: encodeDataOutputScript(rand(10)) }],
            lockTime: 0,
        })
        expect(() => h.chain.submit(missing)).toThrow(/missing inputs/)
        expect(() => h.chain.submit(spend(new Uint8Array(0), 2_000_000))).toThrow(/in-belowout/)
        const { tx1, p } = await h.createContract("c1")
        const a = h.response(tx1, p.markC)
        const b = h.response(tx1, p.markC)
        h.chain.submit(a)
        h.chain.submit(a)
        expect(() => h.chain.submit(b)).toThrow(/double spend/)
    })

    it("the mock chain, journal and ephemeral sponsor key survive a restart (SQLite)", async () => {
        const sql = memSql()
        const cfg = testConfig()
        const open = () =>
            createRuntime({ sql, env: cfg, logger: nullLogger, random: systemRandom, startOptions: { noLoops: true } })
        const a = open()
        await a.ensureStarted()
        a.chain!.mineBlock()
        const addr = a.relay.sponsorAddress
        const tip = a.chain!.tip()
        const b = open()
        await b.ensureStarted()
        expect(b.relay.sponsorAddress).toBe(addr)
        expect(b.chain!.tip()).toEqual(tip)
        expect(b.relay.health().balanceSat).toBe(a.relay.health().balanceSat)
    })

    it("alarm ticks mine blocks, reconcile, and stop when idle", async () => {
        let t = 1_000_000
        const now = () => t
        const rt = createRuntime({
            sql: memSql(),
            env: testConfig({ mockBlockIntervalMs: 10_000 }),
            now,
            logger: nullLogger,
            random: systemRandom,
            startOptions: { noLoops: true },
        })
        await rt.ensureStarted()
        const blocks = rt.chain!.blockCount()
        expect(rt.nextWake()).toBe(1_010_000)
        t = 1_010_000
        expect(await rt.tick()).toBe(1_020_000)
        expect(rt.chain!.blockCount()).toBe(blocks + 1)
        t += IDLE_AFTER_MS + 1
        expect(await rt.tick()).toBeNull()
        rt.touch()
        expect(rt.nextWake()).toBeGreaterThan(t)
    })
})
