import type { ContractStatus, StatusReport } from "@printhash/bsc"
import { describe, expect, it } from "vitest"

import { bulkRefresh } from "../bulk-refresh.js"
import type { IndexEntry } from "../local-index.js"

const id = (n: number): string => n.toString(16).padStart(64, "0")

function entry(n: number, over: Partial<IndexEntry> = {}): IndexEntry {
    return { txid1: id(n), role: "issuer", title: `c${n}`, lastStatus: "PENDING", updatedAt: n, ...over }
}

const report = (status: ContractStatus): StatusReport => ({ status }) as unknown as StatusReport

describe("bulkRefresh (SPEC §8.1)", () => {
    it("runs at most 2 at a time, skips final entries and records successful runs", async () => {
        const entries = [
            entry(1),
            entry(2, { lastStatus: "EXECUTED", tx2Confirmations: 6 }),
            entry(3),
            entry(4, { lastStatus: "EXECUTED", tx2Confirmations: 1 }),
            entry(5),
        ]
        let inFlight = 0
        let peak = 0
        const ran: string[] = []
        const recorded: ContractStatus[] = []
        const progress: Array<[number, number]> = []
        const outcome: Record<string, ContractStatus> = {
            [id(1)]: "PENDING",
            [id(3)]: "UNAVAILABLE",
            [id(4)]: "EXECUTED",
            [id(5)]: "EXPIRED",
        }
        const summary = await bulkRefresh(entries, {
            run: async (e) => {
                inFlight++
                peak = Math.max(peak, inFlight)
                ran.push(e.txid1)
                await new Promise((r) => setTimeout(r, 5))
                inFlight--
                return report(outcome[e.txid1] as ContractStatus)
            },
            record: async (r) => {
                recorded.push(r.status)
                return r.status
            },
            onProgress: (d, t) => progress.push([d, t]),
        })
        expect(peak).toBe(2)
        expect(ran).not.toContain(id(2))
        expect(summary).toMatchObject({ total: 5, updated: 3, skipped: 1, failed: 1, stopped: false })
        expect(recorded.sort()).toEqual(["EXECUTED", "EXPIRED", "PENDING"])
        expect(progress[0]).toEqual([0, 4])
        expect(progress[progress.length - 1]).toEqual([4, 4])
    })

    it("counts thrown runs as failures and honours stop", async () => {
        let stop = false
        const summary = await bulkRefresh([entry(1), entry(2), entry(3)], {
            run: async (e) => {
                stop = true
                if (e.txid1 === id(1)) throw new Error("x")
                return report("PENDING")
            },
            record: async () => "ok",
            shouldStop: () => stop,
            concurrency: 1,
        })
        expect(summary).toMatchObject({ updated: 0, failed: 1, stopped: true, last: null })
    })
})
