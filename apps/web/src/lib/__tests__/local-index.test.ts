import {
    type ContractStatus,
    deriveLocalIndexKeys,
    fromBase64,
    fromHex,
    LOCAL_INDEX_KEY_PREFIX,
    openLocalIndex,
    Party,
    type StatusReport,
    sealLocalIndex,
    type TxFinalityInfo,
    txidHexOfRaw,
} from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import {
    entryFromStatus,
    INDEX_MAX_ENTRIES,
    type IndexEntry,
    type IndexStorage,
    issuedEntry,
    normalizeEntries,
    parseIndexEntry,
    readIndex,
    shouldSkipRefresh,
    updateIndex,
    upsertEntry,
    writeIndex,
} from "../local-index.js"

class MemoryStorage implements IndexStorage {
    readonly map = new Map<string, string>()
    writes = 0
    quotaBytes = Infinity
    getItem(k: string): string | null {
        return this.map.get(k) ?? null
    }
    setItem(k: string, v: string): void {
        if (v.length > this.quotaBytes) {
            const e = new Error("quota")
            e.name = "QuotaExceededError"
            throw e
        }
        this.writes++
        this.map.set(k, v)
    }
    removeItem(k: string): void {
        this.map.delete(k)
    }
}

const KEYS = deriveLocalIndexKeys(fromHex("22".repeat(32)) as Uint8Array)
const T1 = "a1".repeat(32)
const T2 = "b2".repeat(32)

/* localTx に入れる最小の生のトランザクション（version 1、入力 1、出力 1） */
function rawTxHex(seed: number): string {
    const prev = seed.toString(16).padStart(2, "0").repeat(32)
    return `0100000001${prev}0000000000ffffffff0100000000000000000000000000`
}

function entry(over: Partial<IndexEntry> = {}): IndexEntry {
    return { txid1: T1, role: "issuer", title: "NDA", lastStatus: "PENDING", updatedAt: 1000, ...over }
}

function finality(confirmations: number | null): TxFinalityInfo {
    return {
        txid: T2,
        confirmations,
        finality: confirmations !== null && confirmations >= 1 ? "1conf" : "unconfirmed",
        inclusion: null,
        inclusionProblem: null,
        blockHash: null,
        height: null,
        blockTime: null,
    }
}

function report(status: ContractStatus, over: Partial<Record<keyof StatusReport, unknown>> = {}): StatusReport {
    return {
        status,
        id: T1,
        role: Party.Counterparty,
        markerCheck: "MATCH",
        contract: { doc: { meta: { title: "Service agreement" } } },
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

describe("parseIndexEntry (decrypted JSON is still untrusted)", () => {
    it("accepts a complete entry", () => {
        const e = entry({ txid2: T2, localTx1: { rawTx: rawTxHex(1), submittedAt: 5 }, tx2Confirmations: 3 })
        expect(parseIndexEntry(JSON.parse(JSON.stringify(e)))).toEqual(e)
    })

    it.each([
        ["bad txid", { txid1: "A1".repeat(32) }],
        ["short txid", { txid1: "a1" }],
        ["bad role", { role: "witness" }],
        ["bad status", { lastStatus: "DONE" }],
        ["long title", { title: "x".repeat(201) }],
        ["negative time", { updatedAt: -1 }],
        ["float time", { updatedAt: 1.5 }],
        ["bad txid2", { txid2: "zz" }],
        ["bad localTx", { localTx1: { rawTx: "abc", submittedAt: 1 } }],
        ["bad localTx time", { localTx2: { rawTx: "abcd", submittedAt: "1" } }],
        ["bad confirmations", { tx2Confirmations: -2 }],
    ])("rejects %s", (_name, over) => {
        expect(parseIndexEntry({ ...entry(), ...over })).toBeNull()
    })

    it("rejects non-objects", () => {
        expect(parseIndexEntry(null)).toBeNull()
        expect(parseIndexEntry([entry()])).toBeNull()
        expect(parseIndexEntry("x")).toBeNull()
    })
})

describe("normalizeEntries (SPEC §8.5: newest first, ≤ 500, dedupe by txid1)", () => {
    it("sorts, de-duplicates (newest wins) and caps", () => {
        const list = [
            entry({ txid1: T1, updatedAt: 1, title: "old" }),
            entry({ txid1: T2, updatedAt: 3 }),
            entry({ txid1: T1, updatedAt: 2, title: "new" }),
        ]
        const out = normalizeEntries(list)
        expect(out.map((e) => [e.txid1, e.updatedAt])).toEqual([
            [T2, 3],
            [T1, 2],
        ])
        expect(out[1]?.title).toBe("new")
        const many = Array.from({ length: 600 }, (_, i) =>
            entry({ txid1: i.toString(16).padStart(64, "0"), updatedAt: i }),
        )
        const capped = normalizeEntries(many)
        expect(capped).toHaveLength(INDEX_MAX_ENTRIES)
        expect(capped[0]?.updatedAt).toBe(599)
    })

    it("upserts by txid1", () => {
        const out = upsertEntry(
            [entry({ updatedAt: 1 }), entry({ txid1: T2, updatedAt: 2 })],
            entry({ updatedAt: 3, title: "x" }),
        )
        expect(out.map((e) => e.txid1)).toEqual([T1, T2])
        expect(out[0]?.title).toBe("x")
    })
})

describe("entryFromStatus (SPEC §8.5 registration rules)", () => {
    it("never changes an entry on transient lookups", () => {
        for (const s of ["BAD_ID", "NOT_FOUND", "UNAVAILABLE"] as const) {
            expect(entryFromStatus(report(s), entry(), { nowMs: 5 })).toBeNull()
        }
    })

    it("does not register NOT_A_CONTRACT / INVALID / NOT_A_PARTY, but updates an existing entry", () => {
        for (const s of ["NOT_A_CONTRACT", "INVALID", "NOT_A_PARTY"] as const) {
            expect(entryFromStatus(report(s), null, { nowMs: 5 })).toBeNull()
            expect(entryFromStatus(report(s), entry(), { nowMs: 5 })).toMatchObject({ lastStatus: s, updatedAt: 5 })
        }
    })

    it("registers once the role is known, with the decrypted title", () => {
        const e = entryFromStatus(report("PENDING"), null, { nowMs: 7 })
        expect(e).toEqual({
            txid1: T1,
            role: "counterparty",
            title: "Service agreement",
            lastStatus: "PENDING",
            updatedAt: 7,
        })
        expect(entryFromStatus(report("PENDING", { role: Party.Issuer }), null, { nowMs: 7 })?.role).toBe("issuer")
        expect(entryFromStatus(report("PENDING", { role: null }), null, { nowMs: 7 })).toBeNull()
    })

    it("keeps localTx1 until Tx1 has a confirmation", () => {
        const local = { rawTx: rawTxHex(1), submittedAt: 100 }
        const prev = entry({ localTx1: local })
        expect(entryFromStatus(report("PENDING", { tx1: finality(0) }), prev, { nowMs: 1 })?.localTx1).toEqual(local)
        expect(entryFromStatus(report("PENDING", { tx1: finality(1) }), prev, { nowMs: 1 })?.localTx1).toBeUndefined()
    })

    it("stores a just-sent localTx2 and drops it after confirmation or when another answer won", () => {
        const raw = rawTxHex(9)
        const localTxid = txidHexOfRaw(fromHex(raw) as Uint8Array)
        const local = { rawTx: raw, submittedAt: 100 }
        const submitted = entryFromStatus(report("SUBMITTED", { txid2: localTxid }), entry(), {
            nowMs: 1,
            localTx2: local,
        })
        expect(submitted?.localTx2).toEqual(local)
        const mined = entryFromStatus(report("EXECUTED", { txid2: localTxid, tx2: finality(1) }), submitted, {
            nowMs: 2,
        })
        expect(mined?.localTx2).toBeUndefined()
        expect(mined?.tx2Confirmations).toBe(1)
        const other = entryFromStatus(report("DECLINED", { txid2: T2, tx2: finality(0) }), submitted, { nowMs: 3 })
        expect(other?.localTx2).toBeUndefined()
        const stillPending = entryFromStatus(report("PENDING"), submitted, { nowMs: 4 })
        expect(stillPending?.localTx2).toEqual(local)
    })

    it("stores how an ACCEPT expiry was judged (block / device) and validates it when parsing", () => {
        expect(
            entryFromStatus(report("EXECUTED", { tx2: finality(7), expiryBasis: "device" }), entry(), { nowMs: 1 })
                ?.expiryBasis,
        ).toBe("device")
        const block = entryFromStatus(report("LATE_ACCEPT", { tx2: finality(7), expiryBasis: "block" }), entry(), {
            nowMs: 2,
        })
        expect(block?.expiryBasis).toBe("block")
        expect(
            entryFromStatus(report("EXECUTED", { tx2: finality(7) }), entry({ expiryBasis: "device" }), { nowMs: 3 })
                ?.expiryBasis,
        ).toBeUndefined()
        expect(parseIndexEntry({ ...block })).toEqual(block)
        expect(parseIndexEntry({ ...block, expiryBasis: "unknown" })).toBeNull()
    })

    it("builds the issuer entry after POST /v1/contracts", () => {
        const local = { rawTx: rawTxHex(2), submittedAt: 50 }
        expect(issuedEntry({ txid1: T1, title: "T", localTx1: local, nowMs: 9 })).toEqual({
            txid1: T1,
            role: "issuer",
            title: "T",
            lastStatus: "PENDING",
            localTx1: local,
            updatedAt: 9,
        })
        expect(() => issuedEntry({ txid1: "x", title: "T", localTx1: local, nowMs: 9 })).toThrow()
    })
})

describe("shouldSkipRefresh (SPEC §8.1)", () => {
    it("skips terminal entries with ≥ 6 Tx2 confirmations only", () => {
        expect(shouldSkipRefresh(entry({ lastStatus: "EXECUTED", tx2Confirmations: 6 }))).toBe(true)
        expect(shouldSkipRefresh(entry({ lastStatus: "DECLINED", tx2Confirmations: 10 }))).toBe(true)
        expect(shouldSkipRefresh(entry({ lastStatus: "INVALID_RESPONSE", tx2Confirmations: 6 }))).toBe(true)
        expect(shouldSkipRefresh(entry({ lastStatus: "EXECUTED", tx2Confirmations: 5 }))).toBe(false)
        expect(shouldSkipRefresh(entry({ lastStatus: "EXECUTED" }))).toBe(false)
        expect(shouldSkipRefresh(entry({ lastStatus: "PENDING", tx2Confirmations: 99 }))).toBe(false)
    })

    it("never skips a device-clock expiry decision; LATE_ACCEPT only when decided by the block time", () => {
        expect(shouldSkipRefresh(entry({ lastStatus: "EXECUTED", tx2Confirmations: 9, expiryBasis: "device" }))).toBe(
            false,
        )
        expect(shouldSkipRefresh(entry({ lastStatus: "EXECUTED", tx2Confirmations: 9, expiryBasis: "block" }))).toBe(
            true,
        )
        expect(shouldSkipRefresh(entry({ lastStatus: "LATE_ACCEPT", tx2Confirmations: 9, expiryBasis: "block" }))).toBe(
            true,
        )
        expect(
            shouldSkipRefresh(entry({ lastStatus: "LATE_ACCEPT", tx2Confirmations: 9, expiryBasis: "device" })),
        ).toBe(false)
        // 古い版が保存した（basis なし）ものは、もう一度更新し、basis 付きで保存する
        expect(shouldSkipRefresh(entry({ lastStatus: "LATE_ACCEPT", tx2Confirmations: 9 }))).toBe(false)
    })
})

describe("storage (SPEC §8.5 format)", () => {
    it("stores base64(iv12 || AEAD(...)) under the HMAC bucket key with a fresh iv per write", async () => {
        const s = new MemoryStorage()
        const entries = [entry({ updatedAt: 2 }), entry({ txid1: T2, updatedAt: 1 })]
        await writeIndex(KEYS, entries, s)
        const first = s.getItem(KEYS.storageKey)
        expect(KEYS.storageKey.startsWith(LOCAL_INDEX_KEY_PREFIX)).toBe(true)
        expect(first).not.toBeNull()
        const raw = fromBase64(first as string)
        expect(raw).not.toBeNull()
        expect((raw as Uint8Array).length).toBeGreaterThan(12 + 16)
        // 保存した値に読めるものが無い
        expect(first).not.toContain("NDA")
        const opened = await openLocalIndex(KEYS.lEnc, first as string)
        expect(opened.ok && opened.value).toEqual(entries)
        await writeIndex(KEYS, entries, s)
        const second = s.getItem(KEYS.storageKey)
        expect(second).not.toBe(first)
        expect((await readIndex(KEYS, s)).entries).toEqual(entries)
    })

    it("treats an undecryptable value as empty with a warning", async () => {
        const s = new MemoryStorage()
        s.setItem(KEYS.storageKey, "not base64!")
        expect(await readIndex(KEYS, s)).toEqual({ entries: [], warning: "UNREADABLE" })
        const other = deriveLocalIndexKeys(fromHex("33".repeat(32)) as Uint8Array)
        s.setItem(KEYS.storageKey, await sealLocalIndex(other.lEnc, [entry()]))
        expect(await readIndex(KEYS, s)).toEqual({ entries: [], warning: "UNREADABLE" })
        s.setItem(KEYS.storageKey, await sealLocalIndex(KEYS.lEnc, { not: "an array" }))
        expect(await readIndex(KEYS, s)).toEqual({ entries: [], warning: "UNREADABLE" })
    })

    it("drops invalid entries with a warning", async () => {
        const s = new MemoryStorage()
        s.setItem(KEYS.storageKey, await sealLocalIndex(KEYS.lEnc, [entry(), { txid1: "bad" }]))
        expect(await readIndex(KEYS, s)).toEqual({ entries: [entry()], warning: "INVALID_ENTRIES" })
    })

    it("reports unavailable storage", async () => {
        expect(await readIndex(KEYS, null)).toEqual({ entries: [], warning: "STORAGE_UNAVAILABLE" })
        expect((await writeIndex(KEYS, [entry()], null)).warning).toBe("STORAGE_UNAVAILABLE")
    })

    it("drops local raw transactions of other entries when the quota is exceeded", async () => {
        const s = new MemoryStorage()
        const big = { rawTx: "ab".repeat(4000), submittedAt: 1 }
        const entries = [
            entry({ txid1: T1, updatedAt: 3, localTx1: big }),
            entry({ txid1: T2, updatedAt: 2, localTx1: big }),
            entry({ txid1: "c3".repeat(32), updatedAt: 1, localTx2: big }),
        ]
        s.quotaBytes = 16_000
        const r = await writeIndex(KEYS, entries, s, T1)
        expect(r.warning).toBe("QUOTA_TRIMMED")
        const back = (await readIndex(KEYS, s)).entries
        expect(back.find((e) => e.txid1 === T1)?.localTx1).toEqual(big)
        expect(back.filter((e) => e.localTx1 !== undefined || e.localTx2 !== undefined)).toHaveLength(1)
        s.quotaBytes = 10
        expect((await writeIndex(KEYS, entries, s, T1)).warning).toBe("QUOTA")
    })

    it("serialises concurrent read-modify-write updates", async () => {
        const s = new MemoryStorage()
        const ids = Array.from({ length: 8 }, (_, i) => (i + 1).toString(16).padStart(2, "0").repeat(32))
        await Promise.all(
            ids.map((id, i) => updateIndex(KEYS, s, (list) => upsertEntry(list, entry({ txid1: id, updatedAt: i })))),
        )
        const back = (await readIndex(KEYS, s)).entries
        expect(back.map((e) => e.txid1).sort()).toEqual([...ids].sort())
    })
})
