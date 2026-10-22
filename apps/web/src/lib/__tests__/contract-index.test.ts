import { Party, type StatusReport } from "@printhash/bsc"
import { beforeEach, describe, expect, it } from "vitest"

import { findMyEntry, forgetContract, loadMyIndex, recordIssuedContract, recordStatus } from "../contract-index.js"
import type { IndexStorage } from "../local-index.js"
import { captureSession, type KeyValueStorage, loginWithInput, logout, resetSessionForTests } from "../session.js"

class MemoryStorage implements IndexStorage, KeyValueStorage {
    readonly map = new Map<string, string>()
    getItem(k: string): string | null {
        return this.map.get(k) ?? null
    }
    setItem(k: string, v: string): void {
        this.map.set(k, v)
    }
    removeItem(k: string): void {
        this.map.delete(k)
    }
}

const T1 = "e5".repeat(32)
const RAW = `01000000${"01"}${"aa".repeat(32)}00000000${"00"}ffffffff${"01"}0000000000000000${"00"}00000000`

const report = (status: StatusReport["status"]): StatusReport =>
    ({
        status,
        id: T1,
        role: Party.Issuer,
        markerCheck: "MATCH",
        contract: { doc: { meta: { title: "NDA" } } },
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        warnings: [],
    }) as unknown as StatusReport

beforeEach(() => resetSessionForTests())

describe("contract index bound to the session (SPEC §8.5)", () => {
    it("does nothing without a key", async () => {
        const ls = new MemoryStorage()
        expect(
            await recordIssuedContract(
                { txid1: T1, title: "x", localTx1: { rawTx: RAW, submittedAt: 1 }, session: captureSession() },
                ls,
            ),
        ).toEqual({ entries: [], warning: null })
        expect(ls.map.size).toBe(0)
    })

    it("records, updates, finds and forgets entries per key", async () => {
        const ss = new MemoryStorage()
        const ls = new MemoryStorage()
        loginWithInput("33".repeat(32), ss)
        await recordIssuedContract(
            { txid1: T1, title: "NDA", localTx1: { rawTx: RAW, submittedAt: 1 }, session: captureSession() },
            ls,
        )
        expect(ls.map.size).toBe(1)
        const [storedKey] = [...ls.map.keys()]
        // 索引の鍵はプロトコル（bsc の LOCAL_INDEX_KEY_PREFIX）のまま
        expect(storedKey).toMatch(/^besign:idx:v1:[0-9a-f]{16}$/)
        expect((await findMyEntry(T1, ls))?.localTx1?.rawTx).toBe(RAW)

        await recordStatus(report("EXPIRED"), { session: captureSession() }, ls)
        const e = await findMyEntry(T1, ls)
        expect(e?.lastStatus).toBe("EXPIRED")
        expect(e?.localTx1?.rawTx).toBe(RAW)

        // 別の鍵は別の（空の）入れ物を見る
        logout(ss)
        loginWithInput("44".repeat(32), ss)
        expect((await loadMyIndex(ls)).entries).toEqual([])
        logout(ss)
        loginWithInput("33".repeat(32), ss)
        expect((await loadMyIndex(ls)).entries).toHaveLength(1)

        await forgetContract(T1, ls)
        expect((await loadMyIndex(ls)).entries).toEqual([])
    })
})
