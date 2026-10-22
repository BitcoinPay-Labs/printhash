/*
 * ダッシュボードの「すべて更新」（SPEC §8.1）。手で押したときだけ、同時に 2 件まで、6 承認以上の終わった契約は飛ばす。
 * 始めたセッションに縛り、終わったら新しく始めず、チェーンも読まず（古い鍵で復号しない）、何も書かない
 */
import { type BesignNetwork, type ChainReader, determineStatus, type StatusReport } from "@printhash/bsc"
import { mapLimit } from "./concurrency.js"
import { type IndexUpdateResult, recordStatus } from "./contract-index.js"
import { type IndexEntry, type IndexStorage, shouldSkipRefresh, toLocalTx } from "./local-index.js"
import { isSessionCurrent, type SessionCapture } from "./session.js"
import { SessionBoundReader } from "./session-bound.js"

export const BULK_REFRESH_CONCURRENCY = 2

export interface BulkRefreshDeps<R> {
    readonly run: (entry: IndexEntry) => Promise<StatusReport>
    readonly record: (report: StatusReport) => Promise<R>
    readonly onProgress?: (done: number, total: number) => void
    readonly shouldStop?: () => boolean
    readonly concurrency?: number
}

export interface BulkRefreshSummary<R> {
    readonly total: number
    readonly updated: number
    readonly skipped: number
    readonly failed: number
    readonly stopped: boolean
    readonly last: R | null
}

const TRANSIENT = new Set(["BAD_ID", "NOT_FOUND", "UNAVAILABLE"])

export async function bulkRefresh<R>(
    entries: ReadonlyArray<IndexEntry>,
    deps: BulkRefreshDeps<R>,
): Promise<BulkRefreshSummary<R>> {
    const todo = entries.filter((e) => !shouldSkipRefresh(e))
    const skipped = entries.length - todo.length
    let done = 0
    let updated = 0
    let failed = 0
    let last: R | null = null
    deps.onProgress?.(0, todo.length)
    const results = await mapLimit(
        todo,
        deps.concurrency ?? BULK_REFRESH_CONCURRENCY,
        async (entry) => {
            try {
                const report = await deps.run(entry)
                if (TRANSIENT.has(report.status)) {
                    failed++
                } else {
                    last = await deps.record(report)
                    updated++
                }
            } catch {
                failed++
            } finally {
                done++
                deps.onProgress?.(done, todo.length)
            }
        },
        deps.shouldStop ? { shouldStop: deps.shouldStop } : {},
    )
    const stopped = results.some((r) => r.status === "skipped")
    return { total: entries.length, updated, skipped, failed, stopped, last }
}

export interface MyContractsRefreshInput {
    /* 押したときの captureSession() */
    readonly session: SessionCapture | null
    readonly priv: Parameters<typeof determineStatus>[0]["priv"]
    readonly chain: ChainReader
    readonly network: BesignNetwork
    readonly crossCheck: Parameters<typeof determineStatus>[0]["crossCheck"]
    /* 止めるボタンやページを離れたこと */
    readonly stopped?: () => boolean
    readonly onProgress?: (done: number, total: number) => void
    readonly concurrency?: number
    readonly storage?: IndexStorage | null
}

export function refreshMyContracts(
    entries: ReadonlyArray<IndexEntry>,
    input: MyContractsRefreshInput,
): Promise<BulkRefreshSummary<IndexUpdateResult>> {
    const chain = new SessionBoundReader(input.chain, input.session)
    return bulkRefresh<IndexUpdateResult>(entries, {
        run: (entry) =>
            determineStatus({
                id: entry.txid1,
                priv: input.priv,
                chain,
                network: input.network,
                crossCheck: input.crossCheck,
                localTx1: toLocalTx(entry.localTx1),
                localTx2: toLocalTx(entry.localTx2),
            }),
        record: (report) => recordStatus(report, { session: input.session }, input.storage),
        ...(input.onProgress ? { onProgress: input.onProgress } : {}),
        ...(input.concurrency !== undefined ? { concurrency: input.concurrency } : {}),
        shouldStop: () => (input.stopped?.() ?? false) || !isSessionCurrent(input.session),
    })
}
