// 非同期の処理は、始めたセッションに縛られる（SPEC §1.1、§8.5）
// WEB-1: 鍵 A で求めたものを鍵 B の索引に書かず、A がログアウトしたら一括更新は読むのも復号するのもやめる
// WEB-2: ログアウトの時点で待っている、または書いている途中の索引の書き込みは、0 にした L_enc で動かない。
//        索引を壊すことも、すべて 0 の鍵で封をすることもない

import { type ChainReader, encodeDoc, Locale, openLocalIndex, Party, type StatusReport } from "@printhash/bsc"
import { beforeEach, describe, expect, it } from "vitest"
import { refreshMyContracts } from "../bulk-refresh.js"
import { loadMyIndex, recordIssuedContract, recordStatus } from "../contract-index.js"
import {
    type IndexEntry,
    type IndexStorage,
    readIndex,
    UNREADABLE_BACKUP_SUFFIX,
    updateIndex,
    upsertEntry,
    writeIndex,
} from "../local-index.js"
import { buildDocDraft, PLACEHOLDER_ANCHOR, withAnchor } from "../new/draft.js"
import { INITIAL_SEND_STATE, sendContract } from "../new/submit-contract.js"
import {
    captureSession,
    currentLocalIndexKeys,
    holdSession,
    isSessionCurrent,
    type KeyValueStorage,
    loginWithInput,
    logout,
    logoutBlocked,
    resetSessionForTests,
} from "../session.js"
import { SessionBoundReader } from "../session-bound.js"
import { COUNTERPARTY, completeDraft, ISSUER } from "./draft-fixtures.js"
import { FakeRelay } from "./fake-relay.js"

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

const KEY_A = "11".repeat(32) // fixtures の ISSUER と同じ
const KEY_B = "44".repeat(32)
const T1 = "e5".repeat(32)
const T2 = "a7".repeat(32)
const RAW = `01000000${"01"}${"aa".repeat(32)}00000000${"00"}ffffffff${"01"}0000000000000000${"00"}00000000`
const NOW = 1_790_000_000

const report = (id: string, title: string, status: StatusReport["status"] = "PENDING"): StatusReport =>
    ({
        status,
        id,
        role: Party.Issuer,
        markerCheck: "MATCH",
        contract: { doc: { meta: { title } } },
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        warnings: [],
    }) as unknown as StatusReport

const macrotask = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => resetSessionForTests())

describe("session capture (WEB-1)", () => {
    it("a capture is stale after logout, after another login and after a re-login with the same key", () => {
        const ss = new MemoryStorage()
        expect(captureSession()).toBeNull()
        loginWithInput(KEY_A, ss)
        const a = captureSession()
        expect(isSessionCurrent(a)).toBe(true)
        logout(ss)
        expect(isSessionCurrent(a)).toBe(false)
        loginWithInput(KEY_A, ss)
        expect(isSessionCurrent(a)).toBe(false)
        expect(isSessionCurrent(captureSession())).toBe(true)
    })

    it("refuses logout while an irreversible send is held, and allows it after release", () => {
        const ss = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        const cap = captureSession()
        const release = holdSession("send-contract")
        expect(logoutBlocked()).toBe(true)
        expect(logout(ss)).toBe(false)
        expect(isSessionCurrent(cap)).toBe(true)
        expect(ss.map.size).toBe(1)
        release()
        release()
        expect(logoutBlocked()).toBe(false)
        expect(logout(ss)).toBe(true)
        expect(isSessionCurrent(cap)).toBe(false)
    })
})

describe("index writes bound to the session (WEB-1)", () => {
    it("drops a result of key A that arrives after B logged in (B’s index stays untouched)", async () => {
        const ss = new MemoryStorage()
        const ls = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        const capA = captureSession()
        logout(ss)
        loginWithInput(KEY_B, ss)
        const r = await recordStatus(report(T1, "A-secret-title"), { session: capA }, ls)
        expect(r).toEqual({ entries: [], warning: "SESSION_ENDED" })
        const r2 = await recordIssuedContract(
            { txid1: T2, title: "A-secret-title", localTx1: { rawTx: RAW, submittedAt: 1 }, session: capA },
            ls,
        )
        expect(r2.warning).toBe("SESSION_ENDED")
        expect(ls.map.size).toBe(0)
        expect(await loadMyIndex(ls)).toEqual({ entries: [], warning: null })
    })

    it("a bulk refresh started by A stops reading and decrypting at logout and never writes into B’s index", async () => {
        const relay = new FakeRelay({ now: () => NOW })
        const built = buildDocDraft(
            { ...completeDraft(), title: "A-secret-title" },
            {
                issuerPub33: ISSUER.pub33,
                counterpartyPub33: COUNTERPARTY.pub33,
                locale: Locale.Ja,
                createdAt: NOW - 100,
            },
        )
        if (!built.ok) throw new Error("build failed")
        const reviewed = encodeDoc(withAnchor(built.value, PLACEHOLDER_ANCHOR))
        if (!reviewed.ok) throw new Error("encode failed")
        const sent = await sendContract({
            relay: relay.client(),
            issuerPriv: ISSUER.priv,
            docDraft: built.value,
            reviewedDocBytes: reviewed.value,
            state: INITIAL_SEND_STATE,
            now: () => NOW,
            resend: { sleep: async () => undefined },
        })
        if (!sent.ok) throw new Error("send failed")

        const ss = new MemoryStorage()
        const ls = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        const capA = captureSession()
        const entry: IndexEntry = {
            txid1: sent.submitted.txid,
            role: "issuer",
            title: "A-secret-title",
            lastStatus: "PENDING",
            updatedAt: 1,
        }

        // A がログアウトし B がログインするまで Tx1 の取得を止めておく
        let release!: () => void
        const gate = new Promise<void>((r) => (release = r))
        const inner = relay.client()
        let reads = 0
        const chain: ChainReader = {
            getTx: async (id) => {
                reads += 1
                await gate
                return inner.getTx(id)
            },
            getSpent: (id, v) => {
                reads += 1
                return inner.getSpent(id, v)
            },
            getTxStatus: (id) => {
                reads += 1
                return inner.getTxStatus(id)
            },
            getProof: (id) => {
                reads += 1
                return inner.getProof(id)
            },
            getHeader: (h) => {
                reads += 1
                return inner.getHeader(h)
            },
        }
        const running = refreshMyContracts([entry, { ...entry, txid1: T1 }, { ...entry, txid1: T2 }], {
            session: capA,
            priv: ISSUER.priv,
            chain,
            network: "mock",
            crossCheck: null,
            concurrency: 1,
            storage: ls,
        })
        await macrotask()
        expect(reads).toBe(1)

        logout(ss)
        loginWithInput(KEY_B, ss)
        release()
        const summary = await running

        // 止めた読み取りは捨て（A の鍵で復号しない）、ほかの項目は始めない
        expect(summary.updated).toBe(0)
        expect(summary.stopped).toBe(true)
        expect(reads).toBe(1)
        expect(ls.map.size).toBe(0)
        expect((await loadMyIndex(ls)).entries).toEqual([])
    })

    it("SessionBoundReader replaces answers that arrive after the session ended", async () => {
        const ss = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        let release!: () => void
        const gate = new Promise<void>((r) => (release = r))
        const inner: ChainReader = {
            getTx: async () => {
                await gate
                return { ok: true, value: new Uint8Array([1]) }
            },
            getSpent: async () => ({ ok: true, value: { spent: false } }),
            getTxStatus: async () => ({ ok: true, value: { confirmations: 0, blockHeight: null, blockHash: null } }),
            getProof: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "nf", source: "relay" } }),
            getHeader: async () => ({ ok: false, error: { code: "NOT_FOUND", message: "nf", source: "relay" } }),
        }
        const bound = new SessionBoundReader(inner, captureSession())
        expect((await bound.getSpent(T1, 1)).ok).toBe(true)
        const pending = bound.getTx(T1)
        logout(ss)
        release()
        expect(await pending).toMatchObject({ ok: false, error: { code: "NETWORK" } })
        expect((await bound.getSpent(T1, 1)).ok).toBe(false)
    })
})

describe("index writes racing logout (WEB-2)", () => {
    it("keeps the whole index and never seals under the zeroed key, whenever logout lands", async () => {
        for (const delay of [0, 1, 2, 3, 4]) {
            resetSessionForTests()
            const ss = new MemoryStorage()
            const ls = new MemoryStorage()
            loginWithInput(KEY_A, ss)
            const cap = captureSession()
            await recordIssuedContract(
                { txid1: T1, title: "Kept", localTx1: { rawTx: RAW, submittedAt: 1 }, session: cap },
                ls,
            )
            // 待っている 2 つの更新（一括更新の 2 つが同時に終わったときなど）のあとにログアウト
            const p1 = recordStatus(report(T2, "Second"), { session: cap }, ls)
            const p2 = recordStatus(report(T1, "Kept", "EXPIRED"), { session: cap }, ls)
            for (let i = 0; i < delay; i++) await macrotask()
            logout(ss)
            await Promise.all([p1, p2])

            const sealed = [...ls.map.entries()].find(([k]) => !k.endsWith(UNREADABLE_BACKUP_SUFFIX))?.[1]
            expect(sealed).toBeDefined()
            expect((await openLocalIndex(new Uint8Array(32), sealed as string)).ok).toBe(false)

            loginWithInput(KEY_A, ss)
            const back = await loadMyIndex(ls)
            expect(back.warning).toBeNull()
            expect(back.entries.map((e) => e.txid1)).toContain(T1)
        }
    })

    it("a queued update whose session ended reads and writes nothing", async () => {
        const ss = new MemoryStorage()
        const ls = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        const keys = currentLocalIndexKeys()
        if (keys === null) throw new Error("no keys")
        let alive = true
        await writeIndex(keys, [], ls)
        const before = ls.getItem(keys.storageKey)
        alive = false
        const r = await updateIndex(
            keys,
            ls,
            (list) => upsertEntry(list, { txid1: T1, role: "issuer", title: "x", lastStatus: "PENDING", updatedAt: 1 }),
            null,
            () => alive,
        )
        expect(r).toEqual({ entries: [], warning: "SESSION_ENDED" })
        expect(ls.getItem(keys.storageKey)).toBe(before)
        expect(await readIndex(keys, ls, () => false)).toEqual({ entries: [], warning: "SESSION_ENDED" })
    })

    it("refuses to read or seal with an all-zero key", async () => {
        const ls = new MemoryStorage()
        const zero = { lId: new Uint8Array(32), lEnc: new Uint8Array(32), storageKey: "besign:idx:v1:0000000000000000" }
        expect(
            (
                await writeIndex(
                    zero,
                    [{ txid1: T1, role: "issuer", title: "x", lastStatus: "PENDING", updatedAt: 1 }],
                    ls,
                )
            ).warning,
        ).toBe("SESSION_ENDED")
        expect(ls.map.size).toBe(0)
        ls.setItem(zero.storageKey, "AAAA")
        expect((await readIndex(zero, ls)).warning).toBe("SESSION_ENDED")
    })

    it("keeps the first undecryptable value aside before an update replaces it", async () => {
        const ss = new MemoryStorage()
        const ls = new MemoryStorage()
        loginWithInput(KEY_A, ss)
        const keys = currentLocalIndexKeys()
        if (keys === null) throw new Error("no keys")
        ls.setItem(keys.storageKey, "corrupted-value")
        const r = await recordIssuedContract(
            { txid1: T1, title: "New", localTx1: { rawTx: RAW, submittedAt: 1 }, session: captureSession() },
            ls,
        )
        expect(r.warning).toBe("UNREADABLE")
        expect(ls.getItem(keys.storageKey + UNREADABLE_BACKUP_SUFFIX)).toBe("corrupted-value")
        expect((await loadMyIndex(ls)).entries.map((e) => e.txid1)).toEqual([T1])
    })
})
