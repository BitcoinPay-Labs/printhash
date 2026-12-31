/*
 * ログイン中の鍵の、このブラウザの契約の索引（SPEC §8.5）。
 * 書き込みは、それを生んだ処理が始めたときのセッションを受け取り、そのセッションが終わっていれば読む前、封の前、書く前に捨てる。
 * 鍵 A で出した結果を鍵 B の索引に書かず、ログアウトで 0 にした鍵で封をしないため
 */
import type { LocalIndexKeys, StatusReport } from "@printhash/bsc"
import {
    entryFromStatus,
    findEntry,
    type IndexAlive,
    type IndexEntry,
    type IndexReadResult,
    type IndexReadWarning,
    type IndexStorage,
    type IndexWriteWarning,
    issuedEntry,
    readIndex,
    removeEntry,
    type StoredLocalTx,
    updateIndex,
    upsertEntry,
} from "./local-index.js"
import { captureSession, currentLocalIndexKeys, isSessionCurrent, type SessionCapture } from "./session.js"

export function browserLocalStorage(): IndexStorage | null {
    try {
        return typeof window !== "undefined" && window.localStorage ? window.localStorage : null
    } catch {
        return null
    }
}

export interface IndexUpdateResult {
    readonly entries: IndexEntry[]
    readonly warning: IndexReadWarning | IndexWriteWarning | null
}

const NO_SESSION: IndexUpdateResult = { entries: [], warning: null }
const SESSION_ENDED: IndexUpdateResult = { entries: [], warning: "SESSION_ENDED" }

function keysFor(cap: SessionCapture | null): { readonly keys: LocalIndexKeys; readonly alive: IndexAlive } | null {
    if (!isSessionCurrent(cap)) return null
    const keys = currentLocalIndexKeys()
    if (keys === null) return null
    // ログアウトは覚えた鍵を捨て、世代も同じ手番で進めるので、どちらかが崩れたら触らない
    return { keys, alive: () => isSessionCurrent(cap) && currentLocalIndexKeys() === keys }
}

export async function loadMyIndex(storage: IndexStorage | null = browserLocalStorage()): Promise<IndexReadResult> {
    const bound = keysFor(captureSession())
    if (bound === null) return { entries: [], warning: null }
    const r = await readIndex(bound.keys, storage, bound.alive)
    return r.warning === "SESSION_ENDED" ? { entries: [], warning: null } : r
}

/* 発行者が §7.1 の検証を通した直後に、返った Tx1 を localTx1 として登録する（§8.2 完了） */
export async function recordIssuedContract(
    input: {
        readonly txid1: string
        readonly title: string
        readonly localTx1: StoredLocalTx
        readonly session: SessionCapture | null
    },
    storage: IndexStorage | null = browserLocalStorage(),
): Promise<IndexUpdateResult> {
    if (input.session === null) return NO_SESSION
    const bound = keysFor(input.session)
    if (bound === null) return SESSION_ENDED
    const entry = issuedEntry({ txid1: input.txid1, title: input.title, localTx1: input.localTx1, nowMs: Date.now() })
    return updateIndex(bound.keys, storage, (entries) => upsertEntry(entries, entry), entry.txid1, bound.alive)
}

/* §6 の判定のあと、役割が分かっていれば登録か更新をする。応答を送った直後は localTx2 を渡す */
export async function recordStatus(
    report: StatusReport,
    opts: { readonly session: SessionCapture | null; readonly localTx2?: StoredLocalTx },
    storage: IndexStorage | null = browserLocalStorage(),
): Promise<IndexUpdateResult> {
    if (opts.session === null || report.id === null) return NO_SESSION
    const bound = keysFor(opts.session)
    if (bound === null) return SESSION_ENDED
    const id = report.id
    const localTx2 = opts.localTx2
    return updateIndex(
        bound.keys,
        storage,
        (entries) => {
            const prev = findEntry(entries, id)
            const next = entryFromStatus(report, prev, { nowMs: Date.now(), ...(localTx2 ? { localTx2 } : {}) })
            return next === null ? entries : upsertEntry(entries, next)
        },
        id,
        bound.alive,
    )
}

export async function findMyEntry(
    txid1: string,
    storage: IndexStorage | null = browserLocalStorage(),
): Promise<IndexEntry | null> {
    const r = await loadMyIndex(storage)
    return findEntry(r.entries, txid1)
}

/* このブラウザの一覧から外す。契約そのものはチェーンに残る */
export async function forgetContract(
    txid1: string,
    storage: IndexStorage | null = browserLocalStorage(),
    session: SessionCapture | null = captureSession(),
): Promise<IndexUpdateResult> {
    if (session === null) return NO_SESSION
    const bound = keysFor(session)
    if (bound === null) return SESSION_ENDED
    return updateIndex(bound.keys, storage, (entries) => removeEntry(entries, txid1), null, bound.alive)
}

/* オフチェーンの支払い完了日を記録する */
export async function recordContractPaid(
    txid1: string,
    paidAt: string,
    session: SessionCapture | null = captureSession(),
    storage: IndexStorage | null = browserLocalStorage(),
): Promise<IndexUpdateResult> {
    if (session === null) return NO_SESSION
    const bound = keysFor(session)
    if (bound === null) return SESSION_ENDED
    return updateIndex(
        bound.keys,
        storage,
        (entries) => {
            const prev = findEntry(entries, txid1)
            if (prev === null) return entries
            return upsertEntry(entries, { ...prev, paidAt, updatedAt: Date.now() })
        },
        txid1,
        bound.alive,
    )
}
