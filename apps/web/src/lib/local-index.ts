/*
 * 端末の中の、暗号化した契約の索引（SPEC §8.5）。
 * localStorage["besign:idx:v1:" + hex(HMAC(L_id,"bucket"))[0:16]] = base64(iv12 || AEAD(L_enc, …, JSON(entries)))
 * 鍵の導出と封は @printhash/bsc が持つ。新しい順に最大 500 件、txid1 で重複を除き、承認が付いた Tx の生データは捨てる。
 * 復号した文書、応答、記入値、作った PDF はここに置かない
 */
import {
    type ContractStatus,
    charCount,
    fromHex,
    type LocalIndexKeys,
    type LocalTx,
    openLocalIndex,
    Party,
    type StatusReport,
    sealLocalIndex,
    TITLE_MAX_CHARS,
    txidHexOfRaw,
} from "@printhash/bsc"

export type IndexRole = "issuer" | "counterparty"

/* 検証した POST のあと端末に残す Tx（16 進、UNIX 秒） */
export interface StoredLocalTx {
    readonly rawTx: string
    readonly submittedAt: number
}

export interface IndexEntry {
    /* 契約アドレス（表示の順の txid、小文字の 16 進） */
    readonly txid1: string
    readonly role: IndexRole
    readonly title: string
    readonly lastStatus: ContractStatus
    readonly txid2?: string
    readonly localTx1?: StoredLocalTx
    readonly localTx2?: StoredLocalTx
    /* 並べ替えに使う、最後に更新した UNIX ミリ秒 */
    readonly updatedAt: number
    /* §8.5 の項目への追加。一括更新で、6 承認以上の終わった契約を飛ばすのに使う（§8.1） */
    readonly tx2Confirmations?: number
    /*
     * 期限付きの同意を何の時刻で判定したか。端末の時刻での判定は暫定なので飛ばさない。
     * LATE_ACCEPT はブロックの時刻で決まったときだけ飛ばす
     */
    readonly expiryBasis?: "block" | "device"
    /* オフチェーンの支払い完了日（YYYY-MM-DD）。領収書発行時に記録する */
    readonly paidAt?: string
}

export const INDEX_MAX_ENTRIES = 500
export const REFRESH_SKIP_CONFIRMATIONS = 6

export const CONTRACT_STATUSES: ReadonlyArray<ContractStatus> = [
    "BAD_ID",
    "NOT_FOUND",
    "UNAVAILABLE",
    "NOT_A_CONTRACT",
    "NOT_A_PARTY",
    "INVALID",
    "PENDING",
    "EXPIRED",
    "SUBMITTED",
    "EXECUTED",
    "LATE_ACCEPT",
    "DECLINED",
    "CANCELLED",
    "INVALID_RESPONSE",
]

export const TERMINAL_STATUSES: ReadonlySet<ContractStatus> = new Set<ContractStatus>([
    "EXECUTED",
    "LATE_ACCEPT",
    "DECLINED",
    "CANCELLED",
    "INVALID_RESPONSE",
])

/* 登録しない状態と、一時的なので既存の項目を上書きしない状態（§8.5） */
const NOT_REGISTERED: ReadonlySet<ContractStatus> = new Set<ContractStatus>([
    "NOT_A_CONTRACT",
    "INVALID",
    "NOT_A_PARTY",
])
const TRANSIENT: ReadonlySet<ContractStatus> = new Set<ContractStatus>(["BAD_ID", "NOT_FOUND", "UNAVAILABLE"])

const HEX64 = /^[0-9a-f]{64}$/
const HEX_EVEN = /^(?:[0-9a-f]{2})+$/

function isNonNegInt(v: unknown): v is number {
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v)
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

function parseLocalTx(v: unknown): StoredLocalTx | null {
    if (!isRecord(v)) return null
    const { rawTx, submittedAt } = v
    if (typeof rawTx !== "string" || !HEX_EVEN.test(rawTx) || !isNonNegInt(submittedAt)) return null
    return { rawTx, submittedAt }
}

/* 復号した 1 件を厳しく確かめる。復号できても中身は信用しない */
export function parseIndexEntry(v: unknown): IndexEntry | null {
    if (!isRecord(v)) return null
    const {
        txid1,
        role,
        title,
        lastStatus,
        txid2,
        localTx1,
        localTx2,
        updatedAt,
        tx2Confirmations,
        expiryBasis,
        paidAt,
    } = v
    if (typeof txid1 !== "string" || !HEX64.test(txid1)) return null
    if (role !== "issuer" && role !== "counterparty") return null
    if (typeof title !== "string" || charCount(title) > TITLE_MAX_CHARS) return null
    if (typeof lastStatus !== "string" || !(CONTRACT_STATUSES as ReadonlyArray<string>).includes(lastStatus))
        return null
    if (!isNonNegInt(updatedAt)) return null
    const out: Mutable<IndexEntry> = { txid1, role, title, lastStatus: lastStatus as ContractStatus, updatedAt }
    if (txid2 !== undefined) {
        if (typeof txid2 !== "string" || !HEX64.test(txid2)) return null
        out.txid2 = txid2
    }
    if (localTx1 !== undefined) {
        const t = parseLocalTx(localTx1)
        if (t === null) return null
        out.localTx1 = t
    }
    if (localTx2 !== undefined) {
        const t = parseLocalTx(localTx2)
        if (t === null) return null
        out.localTx2 = t
    }
    if (tx2Confirmations !== undefined) {
        if (!isNonNegInt(tx2Confirmations)) return null
        out.tx2Confirmations = tx2Confirmations
    }
    if (expiryBasis !== undefined) {
        if (expiryBasis !== "block" && expiryBasis !== "device") return null
        out.expiryBasis = expiryBasis
    }
    if (paidAt !== undefined) {
        if (typeof paidAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(paidAt)) return null
        out.paidAt = paidAt
    }
    return out
}

/* 新しい順、txid1 ごとに 1 件（新しいほうを残す）、最大 500 件 */
export function normalizeEntries(entries: ReadonlyArray<IndexEntry>): IndexEntry[] {
    const sorted = entries
        .map((e, i) => ({ e, i }))
        .sort((a, b) => b.e.updatedAt - a.e.updatedAt || a.i - b.i)
        .map((x) => x.e)
    const seen = new Set<string>()
    const out: IndexEntry[] = []
    for (const e of sorted) {
        if (seen.has(e.txid1)) continue
        seen.add(e.txid1)
        out.push(e)
        if (out.length >= INDEX_MAX_ENTRIES) break
    }
    return out
}

export function upsertEntry(entries: ReadonlyArray<IndexEntry>, entry: IndexEntry): IndexEntry[] {
    return normalizeEntries([entry, ...entries.filter((e) => e.txid1 !== entry.txid1)])
}

export function removeEntry(entries: ReadonlyArray<IndexEntry>, txid1: string): IndexEntry[] {
    return entries.filter((e) => e.txid1 !== txid1)
}

export function findEntry(entries: ReadonlyArray<IndexEntry>, txid1: string): IndexEntry | null {
    return entries.find((e) => e.txid1 === txid1) ?? null
}

/*
 * §8.1 一括更新で飛ばすか。終わった状態で Tx2 が 6 承認以上のもの。
 * ただし端末の時刻で判定した期限と、ブロックの時刻で決まっていない LATE_ACCEPT は、まだ変わり得るので飛ばさない
 */
export function shouldSkipRefresh(e: IndexEntry): boolean {
    if (!TERMINAL_STATUSES.has(e.lastStatus) || (e.tx2Confirmations ?? 0) < REFRESH_SKIP_CONFIRMATIONS) return false
    if (e.expiryBasis === "device") return false
    if (e.lastStatus === "LATE_ACCEPT" && e.expiryBasis !== "block") return false
    return true
}

export function toLocalTx(t: StoredLocalTx | undefined): LocalTx | null {
    return t === undefined ? null : { rawTx: t.rawTx, submittedAt: t.submittedAt }
}

function localTxid(t: StoredLocalTx): string | null {
    const raw = fromHex(t.rawTx)
    return raw === null ? null : txidHexOfRaw(raw)
}

export interface EntryFromStatusOptions {
    /* UNIX ミリ秒 */
    readonly nowMs: number
    /* 送って検証した応答。localTx2 として残す */
    readonly localTx2?: StoredLocalTx
    /* 作って検証した契約（発行者）。localTx1 として残す */
    readonly localTx1?: StoredLocalTx
}

/*
 * §6 の判定のあとに残す項目。null は登録しない（今のままにする）。
 * - BAD_ID、NOT_FOUND、UNAVAILABLE では項目を変えない
 * - NOT_A_CONTRACT、INVALID、NOT_A_PARTY は登録しない。既にある項目は状態だけ変える
 * - それ以外は役割が分かったときだけ登録する
 * - 承認が付いた Tx の生データは消し、チェーン上で別の Tx が使った localTx2 も消す
 */
export function entryFromStatus(
    report: StatusReport,
    prev: IndexEntry | null,
    opts: EntryFromStatusOptions,
): IndexEntry | null {
    if (report.id === null || TRANSIENT.has(report.status)) return null
    if (prev !== null && prev.txid1 !== report.id) throw new Error("entryFromStatus: txid mismatch")
    if (NOT_REGISTERED.has(report.status)) {
        return prev === null ? null : { ...prev, lastStatus: report.status, updatedAt: opts.nowMs }
    }
    if (report.role === null || report.contract === undefined) return null
    const role: IndexRole = report.role === Party.Issuer ? "issuer" : "counterparty"
    const title = report.contract.doc.meta.title

    const out: Mutable<IndexEntry> = { txid1: report.id, role, title, lastStatus: report.status, updatedAt: opts.nowMs }
    if (report.txid2 !== undefined) out.txid2 = report.txid2

    const tx1Confirmed = (report.tx1?.confirmations ?? 0) >= 1
    const localTx1 = opts.localTx1 ?? prev?.localTx1
    if (localTx1 !== undefined && !tx1Confirmed) out.localTx1 = localTx1

    const tx2Confirmed = (report.tx2?.confirmations ?? 0) >= 1
    const localTx2 = opts.localTx2 ?? prev?.localTx2
    if (localTx2 !== undefined && !tx2Confirmed) {
        const lt = localTxid(localTx2)
        const supersededOnChain =
            report.status !== "SUBMITTED" && report.txid2 !== undefined && lt !== null && lt !== report.txid2
        if (lt !== null && !supersededOnChain) out.localTx2 = localTx2
    }

    const c2 = report.tx2?.confirmations
    if (typeof c2 === "number") out.tx2Confirmations = c2
    else if (prev?.tx2Confirmations !== undefined && prev.txid2 === out.txid2)
        out.tx2Confirmations = prev.tx2Confirmations
    // unknown は UNAVAILABLE と一緒にしか来ないので、ここには届かない
    if (report.expiryBasis === "block" || report.expiryBasis === "device") out.expiryBasis = report.expiryBasis
    if (prev?.paidAt !== undefined) out.paidAt = prev.paidAt
    return out
}

/* 発行者が作ったばかりの契約の項目（§7.1 の検証のあと） */
export function issuedEntry(input: {
    readonly txid1: string
    readonly title: string
    readonly localTx1: StoredLocalTx
    readonly nowMs: number
}): IndexEntry {
    if (!HEX64.test(input.txid1)) throw new Error("issuedEntry: txid1 must be 64 lower-case hex")
    return {
        txid1: input.txid1,
        role: "issuer",
        title: input.title,
        lastStatus: "PENDING",
        localTx1: input.localTx1,
        updatedAt: input.nowMs,
    }
}

export interface IndexStorage {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
}

/* SESSION_ENDED は、始めたセッションが読み書きの前に終わったこと。何も読まず、何も書いていない */
export type IndexReadWarning = "UNREADABLE" | "INVALID_ENTRIES" | "STORAGE_UNAVAILABLE" | "SESSION_ENDED"
export type IndexWriteWarning = "QUOTA_TRIMMED" | "QUOTA" | "STORAGE_UNAVAILABLE" | "SESSION_ENDED"

/*
 * 処理が属するセッションが続いているか。復号と封の直前（WebCrypto は同じ手番で鍵を写す）と書く直前に確かめ、
 * ログアウトで 0 にした L_enc を使わず、保存した索引を上書きしない
 */
export type IndexAlive = () => boolean

const ALWAYS_ALIVE: IndexAlive = () => true

/* 復号できなかった最初の値の退避先。上書きしない */
export const UNREADABLE_BACKUP_SUFFIX = ":unreadable"

function isZeroKey(k: Uint8Array): boolean {
    for (let i = 0; i < k.length; i++) if (k[i] !== 0) return false
    return true
}

export interface IndexReadResult {
    readonly entries: IndexEntry[]
    readonly warning: IndexReadWarning | null
}

/* 索引を読んで復号する。失敗は空の索引と警告にする（§8.5） */
export async function readIndex(
    keys: LocalIndexKeys,
    storage: IndexStorage | null,
    alive: IndexAlive = ALWAYS_ALIVE,
): Promise<IndexReadResult> {
    if (storage === null) return { entries: [], warning: "STORAGE_UNAVAILABLE" }
    if (!alive() || isZeroKey(keys.lEnc)) return { entries: [], warning: "SESSION_ENDED" }
    let sealed: string | null
    try {
        sealed = storage.getItem(keys.storageKey)
    } catch {
        return { entries: [], warning: "STORAGE_UNAVAILABLE" }
    }
    if (sealed === null) return { entries: [], warning: null }
    // 生きていることを確かめた同じ手番で鍵を写し、復号のあとで写しを消す
    const k = keys.lEnc.slice()
    let opened: Awaited<ReturnType<typeof openLocalIndex>>
    try {
        opened = await openLocalIndex(k, sealed)
    } finally {
        k.fill(0)
    }
    if (!alive()) return { entries: [], warning: "SESSION_ENDED" }
    if (!opened.ok || !Array.isArray(opened.value)) return { entries: [], warning: "UNREADABLE" }
    const parsed: IndexEntry[] = []
    let dropped = false
    for (const v of opened.value) {
        const e = parseIndexEntry(v)
        if (e === null) dropped = true
        else parsed.push(e)
    }
    return { entries: normalizeEntries(parsed), warning: dropped ? "INVALID_ENTRIES" : null }
}

function isQuotaError(e: unknown): boolean {
    if (typeof e !== "object" || e === null) return false
    const name = (e as { name?: unknown }).name
    const code = (e as { code?: unknown }).code
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014
}

function stripLocalTxs(e: IndexEntry): IndexEntry {
    const out: Mutable<IndexEntry> = { ...e }
    delete out.localTx1
    delete out.localTx2
    return out
}

/* 古い項目から、keepTxid 以外の Tx の生データを count 件ぶん捨てる */
function withoutLocalTxs(entries: ReadonlyArray<IndexEntry>, keepTxid: string | null, count: number): IndexEntry[] {
    const out = entries.slice()
    let removed = 0
    for (let i = out.length - 1; i >= 0 && removed < count; i--) {
        const e = out[i] as IndexEntry
        if (e.txid1 === keepTxid || (e.localTx1 === undefined && e.localTx2 === undefined)) continue
        out[i] = stripLocalTxs(e)
        removed++
    }
    return out
}

/*
 * 暗号化して保存する（書くたびに新しい iv）。容量が足りなければ、古い項目の Tx の生データから順に捨てて書き直す。
 * 生データは伝播を待つあいだの便利のためだけのものなので
 */
export async function writeIndex(
    keys: LocalIndexKeys,
    entries: ReadonlyArray<IndexEntry>,
    storage: IndexStorage | null,
    keepTxid: string | null = null,
    alive: IndexAlive = ALWAYS_ALIVE,
): Promise<{ readonly entries: IndexEntry[]; readonly warning: IndexWriteWarning | null }> {
    if (storage === null) return { entries: normalizeEntries(entries), warning: "STORAGE_UNAVAILABLE" }
    let current = normalizeEntries(entries)
    let trimmed = false
    for (let attempt = 0; attempt < 4; attempt++) {
        if (!alive() || isZeroKey(keys.lEnc)) return { entries: [], warning: "SESSION_ENDED" }
        const k = keys.lEnc.slice()
        let sealed: string
        try {
            sealed = await sealLocalIndex(k, current)
        } finally {
            k.fill(0)
        }
        if (!alive()) return { entries: [], warning: "SESSION_ENDED" }
        try {
            storage.setItem(keys.storageKey, sealed)
            return { entries: current, warning: trimmed ? "QUOTA_TRIMMED" : null }
        } catch (e) {
            if (!isQuotaError(e)) return { entries: current, warning: "STORAGE_UNAVAILABLE" }
            trimmed = true
            current =
                attempt === 0
                    ? withoutLocalTxs(current, keepTxid, Math.ceil(current.length / 2))
                    : attempt === 1
                      ? withoutLocalTxs(current, keepTxid, current.length)
                      : withoutLocalTxs(current, null, current.length)
        }
    }
    return { entries: current, warning: "QUOTA" }
}

const chains = new Map<string, Promise<unknown>>()

/* 復号できない最初の値を、置き換える前に退避する。手で取り戻せるように */
function backupUnreadable(keys: LocalIndexKeys, storage: IndexStorage): void {
    try {
        const backupKey = keys.storageKey + UNREADABLE_BACKUP_SUFFIX
        const value = storage.getItem(keys.storageKey)
        if (value !== null && storage.getItem(backupKey) === null) storage.setItem(backupKey, value)
    } catch {
        // 退避できなくても続ける
    }
}

/*
 * 読んで、変えて、書く。保存先ごとの列に並べ、このタブの中の同時の更新（一括更新の 2 本、状態の判定、送信）が
 * 互いを消さないようにする。始めたセッションが終わっていれば何もしない
 */
export function updateIndex(
    keys: LocalIndexKeys,
    storage: IndexStorage | null,
    mutate: (entries: IndexEntry[]) => IndexEntry[],
    keepTxid: string | null = null,
    alive: IndexAlive = ALWAYS_ALIVE,
): Promise<{ readonly entries: IndexEntry[]; readonly warning: IndexReadWarning | IndexWriteWarning | null }> {
    const prev = chains.get(keys.storageKey) ?? Promise.resolve()
    const run = prev.then(async () => {
        const read = await readIndex(keys, storage, alive)
        if (read.warning === "SESSION_ENDED") return { entries: [], warning: read.warning }
        // §8.5: 復号できない索引は空として扱い、古い値は退避してから置き換える
        if (read.warning === "UNREADABLE" && storage !== null) backupUnreadable(keys, storage)
        const next = mutate(read.entries)
        const written = await writeIndex(keys, next, storage, keepTxid, alive)
        return { entries: written.entries, warning: written.warning ?? read.warning }
    })
    chains.set(
        keys.storageKey,
        run.catch(() => undefined),
    )
    return run
}
