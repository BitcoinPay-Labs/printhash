// journal_test.go・torn_test.go の SQLite 版。追記と読み戻し、状態の更新の併合、壊れた記録、圧縮、失敗した書き込みが残らないこと

import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import {
    fromStatementDb,
    JournalCorruptError,
    type JournalRecord,
    JournalState,
    RelayDb,
    retainJournal,
    type SqlHandle,
} from "../src/index"

function open(db = new DatabaseSync(":memory:")): { db: DatabaseSync; rdb: RelayDb } {
    const rdb = new RelayDb(fromStatementDb(db))
    rdb.migrate()
    return { db, rdb }
}

function rec(txid: string, state: JournalRecord["state"], over: Partial<JournalRecord> = {}): JournalRecord {
    return {
        txid,
        kind: "contract",
        reservedInputs: [{ outpoint: `${"e".repeat(64)}:0`, satoshis: 5000 }],
        changeOutpoints: [],
        parentTxids: [],
        idemKey: `C${txid}`,
        state,
        updatedAt: 1000,
        createdAt: 1000,
        spendSat: 10,
        feeSat: 10,
        ...over,
    }
}

const A = "a".repeat(64)
const B = "b".repeat(64)

describe("journal", () => {
    it("appends, merges updates and replays in first-seen order", () => {
        const { rdb } = open()
        rdb.insertJournal(rec(A, JournalState.Signed), Uint8Array.of(1, 2, 3))
        rdb.insertJournal(rec(B, JournalState.Signed, { createdAt: 2000 }), Uint8Array.of(4))
        rdb.updateJournal(rec(A, JournalState.Seen, { createdAt: 0, updatedAt: 3000 }))
        const rows = rdb.loadJournal()
        expect(rows.map((r) => r.record.txid)).toEqual([A, B])
        expect(rows[0]?.record.state).toBe(JournalState.Seen)
        expect(rows[0]?.record.createdAt).toBe(1000)
        expect(rows[0]?.record.updatedAt).toBe(3000)
        expect(Array.from(rows[0]?.raw ?? [])).toEqual([1, 2, 3])
    })

    it("migrate is idempotent and data survives reopening", () => {
        const { db, rdb } = open()
        rdb.insertJournal(rec(A, JournalState.Submitted), Uint8Array.of(9))
        const again = open(db).rdb
        again.migrate()
        expect(again.loadJournal().map((r) => r.record.state)).toEqual([JournalState.Submitted])
    })

    it("a corrupt record stops loading", () => {
        const { db, rdb } = open()
        rdb.insertJournal(rec(A, JournalState.Signed), Uint8Array.of(1))
        db.prepare("UPDATE journal SET record = ? WHERE txid = ?").run('{"txid":"x"', A)
        expect(() => rdb.loadJournal()).toThrow(JournalCorruptError)
    })

    it("rejects invalid records", () => {
        const { rdb } = open()
        expect(() => rdb.insertJournal(rec("", JournalState.Signed), Uint8Array.of(1))).toThrow()
        expect(() => rdb.insertJournal(rec(A, "BOGUS" as never), Uint8Array.of(1))).toThrow()
        expect(() => rdb.updateJournal(rec(B, JournalState.Seen))).toThrow(/unknown txid/)
    })

    it("retention drops FAILED and old MINED, keeps the rest; compaction deletes rows", () => {
        const now = 100 * 3_600_000
        const keep = retainJournal(
            [
                rec(A, JournalState.Failed),
                rec(B, JournalState.Mined, { updatedAt: now - 49 * 3_600_000 }),
                rec("c".repeat(64), JournalState.Mined, { updatedAt: now - 3_600_000, createdAt: 5 }),
                rec("d".repeat(64), JournalState.Submitted, { createdAt: 1 }),
            ],
            now,
            48 * 3_600_000,
        )
        expect(keep.map((r) => r.txid[0])).toEqual(["d", "c"])
        const { rdb } = open()
        rdb.insertJournal(rec(A, JournalState.Failed), Uint8Array.of(1))
        rdb.insertJournal(rec(B, JournalState.Seen), Uint8Array.of(2))
        rdb.deleteJournal([A])
        expect(rdb.loadJournal().map((r) => r.record.txid)).toEqual([B])
        expect(rdb.countJournal()).toBe(1)
    })

    it("a failed write inside a transaction leaves nothing behind (no torn record)", () => {
        const { db } = open()
        const base = fromStatementDb(db)
        let fail = false
        const flaky: SqlHandle = {
            exec: (q, ...b) => {
                if (fail && q.startsWith("INSERT INTO mock_out")) throw new Error("disk full")
                return base.exec(q, ...b)
            },
            transaction: base.transaction,
        }
        const rdb = new RelayDb(flaky)
        fail = true
        expect(() =>
            rdb.mockInsertTx({ txid: A, raw: Uint8Array.of(1), height: -1, idx: 0 }, [{ script: "00", sats: 1 }], []),
        ).toThrow(/disk full/)
        expect(rdb.mockTx(A)).toBeNull()
        fail = false
        rdb.mockInsertTx({ txid: A, raw: Uint8Array.of(1), height: -1, idx: 0 }, [{ script: "00", sats: 1 }], [])
        expect(rdb.mockTx(A)).not.toBeNull()
    })
})

describe("other tables", () => {
    it("meta, reservations, pending releases, dead txids", () => {
        const { rdb } = open()
        expect(rdb.getMeta("k")).toBeNull()
        rdb.setMeta("k", "v")
        rdb.setMeta("k", "w")
        expect(rdb.getMeta("k")).toBe("w")
        rdb.putReservation({ id: "r1", txid: A, vout: 1, sats: 5000, expiresAt: 9 })
        expect(rdb.listReservations()).toEqual([{ id: "r1", txid: A, vout: 1, sats: 5000, expiresAt: 9 }])
        rdb.deleteReservation("r1")
        expect(rdb.listReservations()).toEqual([])
        rdb.putPendingRelease({ outpoint: `${A}:0`, srcTxid: A, vout: 0, sats: 1, attempts: 2 })
        expect(rdb.listPendingReleases()[0]?.attempts).toBe(2)
        rdb.addDead(A)
        rdb.addDead(A)
        expect(rdb.listDead()).toEqual([A])
    })

    it("raw cache evicts the oldest entries beyond its byte budget", () => {
        const { rdb } = open()
        rdb.putRawCache(A, new Uint8Array(60), 100)
        rdb.putRawCache(B, new Uint8Array(60), 100)
        expect(rdb.getRawCache(A)).toBeNull()
        expect(rdb.getRawCache(B)?.length).toBe(60)
        rdb.putRawCache("c".repeat(64), new Uint8Array(200), 100)
        expect(rdb.getRawCache("c".repeat(64))).toBeNull()
    })
})
