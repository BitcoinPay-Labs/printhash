// 型付きの読み書き。SQL はここにだけ書く

import { type JournalRecord, type JournalRow, parseJournalRecord } from "./journal"
import { SCHEMA, SCHEMA_VERSION } from "./schema"
import { asBytes, asNumber, asText, type SqlHandle, type SqlRow, toBlob } from "./sql"

export class JournalCorruptError extends Error {
    constructor(message: string) {
        super(message)
        this.name = "JournalCorruptError"
    }
}

export interface ReservationRow {
    readonly id: string
    readonly txid: string
    readonly vout: number
    readonly sats: number
    /** UNIX ミリ秒 */
    readonly expiresAt: number
}

export interface PendingReleaseRow {
    readonly outpoint: string
    readonly srcTxid: string
    readonly vout: number
    readonly sats: number
    readonly attempts: number
}

export interface MockBlockRow {
    readonly height: number
    readonly hash: string
    readonly header: Uint8Array
    readonly merkle: string
    readonly time: number
    readonly nonce: number
    /** 表示順の txid。添字がブロック内の位置 */
    readonly txids: readonly string[]
}

export interface MockTxRow {
    readonly txid: string
    readonly raw: Uint8Array
    /** -1 はメモリプール */
    readonly height: number
    readonly idx: number
}

export interface MockOutRow {
    readonly txid: string
    readonly vout: number
    readonly sats: number
}

export interface MockSpenderRow {
    readonly txid: string
    readonly vin: number
}

export type MockFlagKind = "rejected" | "woc_fail"

export interface PasskeyLinkRow {
    readonly prfHash: string
    readonly pubHex: string
    readonly credId: string
    readonly label: string
    readonly wrappedPriv: string
    readonly iv: string
    readonly createdAt: number
}

export interface AccountProfileRow {
    readonly pubHex: string
    readonly encProfile: string
    readonly iv: string
    readonly updatedAt: number
}

export interface AccountContactsRow {
    readonly pubHex: string
    readonly encContacts: string
    readonly iv: string
    readonly updatedAt: number
}

export type McpApiKeyScope = "draft" | "full"

export interface McpApiKeyRow {
    readonly keyHash: string
    readonly keyPrefix: string
    readonly pubHex: string
    readonly label: string
    readonly scope: McpApiKeyScope
    readonly agentWif: string | null
    readonly createdAt: number
    readonly lastUsedAt: number | null
}

/** 検証済み生 Tx のキャッシュの上限（バイト） */
export const RAW_CACHE_MAX_BYTES = 64 * 1024 * 1024

export class RelayDb {
    readonly sql: SqlHandle
    private rawCacheBytes: number | null = null

    constructor(sql: SqlHandle) {
        this.sql = sql
    }

    /** スキーマを作る。何度呼んでもよい */
    migrate(): void {
        for (const s of SCHEMA) this.sql.exec(s)
        const v = this.getMeta("schema_version")
        if (v === null) this.setMeta("schema_version", String(SCHEMA_VERSION))
        else if (Number(v) > SCHEMA_VERSION) throw new Error(`database schema ${v} is newer than ${SCHEMA_VERSION}`)
    }

    transaction<T>(fn: () => T): T {
        return this.sql.transaction(fn)
    }

    // ---- meta

    getMeta(key: string): string | null {
        const rows = this.sql.exec("SELECT value FROM meta WHERE key = ?", key).toArray()
        const r = rows[0]
        return r ? asText(r.value) : null
    }

    setMeta(key: string, value: string): void {
        this.sql.exec(
            "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            key,
            value,
        )
    }

    deleteMeta(key: string): void {
        this.sql.exec("DELETE FROM meta WHERE key = ?", key)
    }

    // ---- journal

    /** 記録した順にすべて読む。壊れた記録があれば JournalCorruptError */
    loadJournal(): JournalRow[] {
        const rows = this.sql.exec("SELECT seq, txid, raw, record FROM journal ORDER BY seq").toArray()
        return rows.map((r) => {
            const rec = parseJournalRecord(asText(r.record))
            if (rec === null || rec.txid !== asText(r.txid)) {
                throw new JournalCorruptError(`corrupt journal record #${asNumber(r.seq)}`)
            }
            return { record: rec, raw: asBytes(r.raw) }
        })
    }

    /** 新しい Tx を記録する。同じ txid が既にあれば状態の更新として扱う */
    insertJournal(rec: JournalRecord, raw: Uint8Array): void {
        assertRecord(rec)
        this.sql.exec(
            `INSERT INTO journal (txid, raw, state, record) VALUES (?, ?, ?, ?)
             ON CONFLICT(txid) DO UPDATE SET state = excluded.state, record = excluded.record`,
            rec.txid,
            toBlob(raw),
            rec.state,
            JSON.stringify(rec),
        )
    }

    /** 状態の更新。createdAt が 0 なら前の値を残す（JSONL の merge と同じ） */
    updateJournal(rec: JournalRecord): void {
        assertRecord(rec)
        let next = rec
        if (rec.createdAt === 0) {
            const prev = this.sql.exec("SELECT record FROM journal WHERE txid = ?", rec.txid).toArray()[0]
            const p = prev ? parseJournalRecord(asText(prev.record)) : null
            if (p) next = { ...rec, createdAt: p.createdAt }
        }
        const rows = this.sql
            .exec(
                "UPDATE journal SET state = ?, record = ? WHERE txid = ? RETURNING txid",
                next.state,
                JSON.stringify(next),
                next.txid,
            )
            .toArray()
        if (rows.length === 0) throw new Error(`journal update for unknown txid ${rec.txid}`)
    }

    deleteJournal(txids: readonly string[]): void {
        if (txids.length === 0) return
        this.transaction(() => {
            for (const t of txids) this.sql.exec("DELETE FROM journal WHERE txid = ?", t)
        })
    }

    countJournal(): number {
        const r = this.sql.exec("SELECT COUNT(*) AS n FROM journal").toArray()[0]
        return r ? asNumber(r.n) : 0
    }

    // ---- reservations

    listReservations(): ReservationRow[] {
        return this.sql
            .exec("SELECT id, txid, vout, sats, expires_at FROM reservation")
            .toArray()
            .map((r) => ({
                id: asText(r.id),
                txid: asText(r.txid),
                vout: asNumber(r.vout),
                sats: asNumber(r.sats),
                expiresAt: asNumber(r.expires_at),
            }))
    }

    putReservation(r: ReservationRow): void {
        this.sql.exec(
            `INSERT INTO reservation (id, txid, vout, sats, expires_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET txid = excluded.txid, vout = excluded.vout, sats = excluded.sats, expires_at = excluded.expires_at`,
            r.id,
            r.txid,
            r.vout,
            r.sats,
            r.expiresAt,
        )
    }

    deleteReservation(id: string): void {
        this.sql.exec("DELETE FROM reservation WHERE id = ?", id)
    }

    // ---- pending releases

    listPendingReleases(): PendingReleaseRow[] {
        return this.sql
            .exec("SELECT outpoint, src_txid, vout, sats, attempts FROM pending_release")
            .toArray()
            .map((r) => ({
                outpoint: asText(r.outpoint),
                srcTxid: asText(r.src_txid),
                vout: asNumber(r.vout),
                sats: asNumber(r.sats),
                attempts: asNumber(r.attempts),
            }))
    }

    putPendingRelease(r: PendingReleaseRow): void {
        this.sql.exec(
            `INSERT INTO pending_release (outpoint, src_txid, vout, sats, attempts) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(outpoint) DO UPDATE SET src_txid = excluded.src_txid, vout = excluded.vout, sats = excluded.sats, attempts = excluded.attempts`,
            r.outpoint,
            r.srcTxid,
            r.vout,
            r.sats,
            r.attempts,
        )
    }

    deletePendingRelease(outpoint: string): void {
        this.sql.exec("DELETE FROM pending_release WHERE outpoint = ?", outpoint)
    }

    // ---- dead txids

    listDead(): string[] {
        return this.sql
            .exec("SELECT txid FROM dead_tx")
            .toArray()
            .map((r) => asText(r.txid))
    }

    addDead(txid: string): void {
        this.sql.exec("INSERT OR IGNORE INTO dead_tx (txid) VALUES (?)", txid)
    }

    // ---- verified raw tx cache

    getRawCache(txid: string): Uint8Array | null {
        const r = this.sql.exec("SELECT raw FROM raw_cache WHERE txid = ?", txid).toArray()[0]
        return r ? asBytes(r.raw) : null
    }

    putRawCache(txid: string, raw: Uint8Array, maxBytes = RAW_CACHE_MAX_BYTES): void {
        if (raw.length > maxBytes) return
        this.transaction(() => {
            if (this.rawCacheBytes === null) {
                const s = this.sql.exec("SELECT COALESCE(SUM(bytes), 0) AS b FROM raw_cache").toArray()[0]
                this.rawCacheBytes = s ? asNumber(s.b) : 0
            }
            const prev = this.sql.exec("SELECT bytes FROM raw_cache WHERE txid = ?", txid).toArray()[0]
            if (prev) this.rawCacheBytes -= asNumber(prev.bytes)
            const seqRow = this.sql.exec("SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM raw_cache").toArray()[0]
            this.sql.exec(
                `INSERT INTO raw_cache (txid, raw, bytes, seq) VALUES (?, ?, ?, ?)
                 ON CONFLICT(txid) DO UPDATE SET raw = excluded.raw, bytes = excluded.bytes, seq = excluded.seq`,
                txid,
                toBlob(raw),
                raw.length,
                seqRow ? asNumber(seqRow.s) : 1,
            )
            this.rawCacheBytes += raw.length
            while (this.rawCacheBytes > maxBytes) {
                const old = this.sql
                    .exec("DELETE FROM raw_cache WHERE seq = (SELECT MIN(seq) FROM raw_cache) RETURNING bytes")
                    .toArray()[0]
                if (!old) break
                this.rawCacheBytes -= asNumber(old.bytes)
            }
        })
    }

    // ---- mock chain

    mockBlockCount(): number {
        const r = this.sql.exec("SELECT COUNT(*) AS n FROM mock_block").toArray()[0]
        return r ? asNumber(r.n) : 0
    }

    mockBlockAt(height: number): MockBlockRow | null {
        const r = this.sql.exec("SELECT * FROM mock_block WHERE height = ?", height).toArray()[0]
        return r ? blockRow(r) : null
    }

    mockBlockByHash(hash: string): MockBlockRow | null {
        const r = this.sql.exec("SELECT * FROM mock_block WHERE hash = ?", hash).toArray()[0]
        return r ? blockRow(r) : null
    }

    mockTip(): MockBlockRow | null {
        const r = this.sql.exec("SELECT * FROM mock_block ORDER BY height DESC LIMIT 1").toArray()[0]
        return r ? blockRow(r) : null
    }

    mockInsertBlock(b: MockBlockRow): void {
        this.sql.exec(
            "INSERT INTO mock_block (height, hash, header, merkle, time, nonce, txids) VALUES (?, ?, ?, ?, ?, ?, ?)",
            b.height,
            b.hash,
            toBlob(b.header),
            b.merkle,
            b.time,
            b.nonce,
            JSON.stringify(b.txids),
        )
    }

    mockTx(txid: string): MockTxRow | null {
        const r = this.sql.exec("SELECT txid, raw, height, idx FROM mock_tx WHERE txid = ?", txid).toArray()[0]
        return r
            ? { txid: asText(r.txid), raw: asBytes(r.raw), height: asNumber(r.height), idx: asNumber(r.idx) }
            : null
    }

    mockTxHeight(txid: string): number | null {
        const r = this.sql.exec("SELECT height FROM mock_tx WHERE txid = ?", txid).toArray()[0]
        return r ? asNumber(r.height) : null
    }

    /** Tx とその出力・使用を 1 回で記録する */
    mockInsertTx(
        tx: { txid: string; raw: Uint8Array; height: number; idx: number },
        outputs: readonly { script: string; sats: number }[],
        spends: readonly string[],
    ): void {
        this.transaction(() => {
            const seqRow = this.sql.exec("SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM mock_tx").toArray()[0]
            this.sql.exec(
                "INSERT INTO mock_tx (txid, raw, height, idx, seq) VALUES (?, ?, ?, ?, ?)",
                tx.txid,
                toBlob(tx.raw),
                tx.height,
                tx.idx,
                seqRow ? asNumber(seqRow.s) : 1,
            )
            outputs.forEach((o, vout) => {
                this.sql.exec(
                    "INSERT INTO mock_out (txid, vout, script, sats) VALUES (?, ?, ?, ?)",
                    tx.txid,
                    vout,
                    o.script,
                    o.sats,
                )
            })
            spends.forEach((op, vin) => {
                this.sql.exec(
                    "INSERT INTO mock_spent (outpoint, spender, vin) VALUES (?, ?, ?) ON CONFLICT(outpoint) DO UPDATE SET spender = excluded.spender, vin = excluded.vin",
                    op,
                    tx.txid,
                    vin,
                )
            })
        })
    }

    mockMempool(): string[] {
        return this.sql
            .exec("SELECT txid FROM mock_tx WHERE height = -1 ORDER BY seq")
            .toArray()
            .map((r) => asText(r.txid))
    }

    mockSetTxBlock(txid: string, height: number, idx: number): void {
        this.sql.exec("UPDATE mock_tx SET height = ?, idx = ? WHERE txid = ?", height, idx, txid)
    }

    mockOutput(txid: string, vout: number): { script: string; sats: number } | null {
        const r = this.sql
            .exec("SELECT script, sats FROM mock_out WHERE txid = ? AND vout = ?", txid, vout)
            .toArray()[0]
        return r ? { script: asText(r.script), sats: asNumber(r.sats) } : null
    }

    mockOutputCount(txid: string): number {
        const r = this.sql.exec("SELECT COUNT(*) AS n FROM mock_out WHERE txid = ?", txid).toArray()[0]
        return r ? asNumber(r.n) : 0
    }

    mockOutputsByScript(script: string): MockOutRow[] {
        return this.sql
            .exec(
                "SELECT o.txid, o.vout, o.sats FROM mock_out o JOIN mock_tx t ON t.txid = o.txid WHERE o.script = ? ORDER BY t.seq, o.vout",
                script,
            )
            .toArray()
            .map((r) => ({ txid: asText(r.txid), vout: asNumber(r.vout), sats: asNumber(r.sats) }))
    }

    mockSpender(outpoint: string): MockSpenderRow | null {
        const r = this.sql.exec("SELECT spender, vin FROM mock_spent WHERE outpoint = ?", outpoint).toArray()[0]
        return r ? { txid: asText(r.spender), vin: asNumber(r.vin) } : null
    }

    mockHasFlag(kind: MockFlagKind, txid: string): boolean {
        return (
            this.sql.exec("SELECT 1 AS x FROM mock_flag WHERE kind = ? AND txid = ?", kind, txid).toArray().length > 0
        )
    }

    mockSetFlag(kind: MockFlagKind, txid: string, on: boolean): void {
        if (on) this.sql.exec("INSERT OR IGNORE INTO mock_flag (kind, txid) VALUES (?, ?)", kind, txid)
        else this.sql.exec("DELETE FROM mock_flag WHERE kind = ? AND txid = ?", kind, txid)
    }

    // ---- vault (passkey_link / account_profile)

    upsertPasskeyLink(row: PasskeyLinkRow): void {
        this.sql.exec(
            `INSERT INTO passkey_link (prf_hash, pub_hex, cred_id, label, wrapped_priv, iv, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(prf_hash, pub_hex) DO UPDATE SET
                cred_id = excluded.cred_id,
                label = excluded.label,
                wrapped_priv = excluded.wrapped_priv,
                iv = excluded.iv`,
            row.prfHash,
            row.pubHex,
            row.credId,
            row.label,
            row.wrappedPriv,
            row.iv,
            row.createdAt,
        )
    }

    deletePasskeyLink(prfHash: string, pubHex: string): boolean {
        const before = this.sql
            .exec("SELECT 1 AS x FROM passkey_link WHERE prf_hash = ? AND pub_hex = ?", prfHash, pubHex)
            .toArray().length
        if (before === 0) return false
        this.sql.exec("DELETE FROM passkey_link WHERE prf_hash = ? AND pub_hex = ?", prfHash, pubHex)
        return true
    }

    passkeyLinksByPrfHash(prfHash: string): PasskeyLinkRow[] {
        return this.sql
            .exec(
                "SELECT prf_hash, pub_hex, cred_id, label, wrapped_priv, iv, created_at FROM passkey_link WHERE prf_hash = ? ORDER BY created_at ASC",
                prfHash,
            )
            .toArray()
            .map(passkeyLinkRow)
    }

    passkeyLinksByPubHex(pubHex: string): PasskeyLinkRow[] {
        return this.sql
            .exec(
                "SELECT prf_hash, pub_hex, cred_id, label, wrapped_priv, iv, created_at FROM passkey_link WHERE pub_hex = ? ORDER BY created_at ASC",
                pubHex,
            )
            .toArray()
            .map(passkeyLinkRow)
    }

    upsertAccountProfile(row: AccountProfileRow): void {
        this.sql.exec(
            `INSERT INTO account_profile (pub_hex, enc_profile, iv, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(pub_hex) DO UPDATE SET
                enc_profile = excluded.enc_profile,
                iv = excluded.iv,
                updated_at = excluded.updated_at`,
            row.pubHex,
            row.encProfile,
            row.iv,
            row.updatedAt,
        )
    }

    accountProfile(pubHex: string): AccountProfileRow | null {
        const r = this.sql
            .exec("SELECT pub_hex, enc_profile, iv, updated_at FROM account_profile WHERE pub_hex = ?", pubHex)
            .toArray()[0]
        return r ? accountProfileRow(r) : null
    }

    upsertAccountContacts(row: AccountContactsRow): void {
        this.sql.exec(
            `INSERT INTO account_contacts (pub_hex, enc_contacts, iv, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(pub_hex) DO UPDATE SET
                enc_contacts = excluded.enc_contacts,
                iv = excluded.iv,
                updated_at = excluded.updated_at`,
            row.pubHex,
            row.encContacts,
            row.iv,
            row.updatedAt,
        )
    }

    accountContacts(pubHex: string): AccountContactsRow | null {
        const r = this.sql
            .exec("SELECT pub_hex, enc_contacts, iv, updated_at FROM account_contacts WHERE pub_hex = ?", pubHex)
            .toArray()[0]
        return r ? accountContactsRow(r) : null
    }

    insertMcpApiKey(row: McpApiKeyRow): void {
        this.sql.exec(
            `INSERT INTO mcp_api_key (key_hash, key_prefix, pub_hex, label, scope, agent_wif, created_at, last_used_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            row.keyHash,
            row.keyPrefix,
            row.pubHex,
            row.label,
            row.scope,
            row.agentWif,
            row.createdAt,
            row.lastUsedAt,
        )
    }

    listMcpApiKeysByPubHex(pubHex: string): McpApiKeyRow[] {
        return this.sql
            .exec(
                "SELECT key_hash, key_prefix, pub_hex, label, scope, agent_wif, created_at, last_used_at FROM mcp_api_key WHERE pub_hex = ? ORDER BY created_at DESC",
                pubHex,
            )
            .toArray()
            .map(mcpApiKeyRow)
    }

    findMcpApiKeyByHash(keyHash: string): McpApiKeyRow | null {
        const r = this.sql
            .exec(
                "SELECT key_hash, key_prefix, pub_hex, label, scope, agent_wif, created_at, last_used_at FROM mcp_api_key WHERE key_hash = ?",
                keyHash,
            )
            .toArray()[0]
        return r ? mcpApiKeyRow(r) : null
    }

    touchMcpApiKey(keyHash: string, nowMs: number): void {
        this.sql.exec("UPDATE mcp_api_key SET last_used_at = ? WHERE key_hash = ?", nowMs, keyHash)
    }

    deleteMcpApiKey(keyHash: string, pubHex: string): boolean {
        const existing = this.sql
            .exec("SELECT 1 FROM mcp_api_key WHERE key_hash = ? AND pub_hex = ?", keyHash, pubHex)
            .toArray()
        if (existing.length === 0) return false
        this.sql.exec("DELETE FROM mcp_api_key WHERE key_hash = ? AND pub_hex = ?", keyHash, pubHex)
        return true
    }
}

function passkeyLinkRow(r: SqlRow): PasskeyLinkRow {
    return {
        prfHash: asText(r.prf_hash),
        pubHex: asText(r.pub_hex),
        credId: asText(r.cred_id),
        label: asText(r.label),
        wrappedPriv: asText(r.wrapped_priv),
        iv: asText(r.iv),
        createdAt: asNumber(r.created_at),
    }
}

function accountProfileRow(r: SqlRow): AccountProfileRow {
    return {
        pubHex: asText(r.pub_hex),
        encProfile: asText(r.enc_profile),
        iv: asText(r.iv),
        updatedAt: asNumber(r.updated_at),
    }
}

function accountContactsRow(r: SqlRow): AccountContactsRow {
    return {
        pubHex: asText(r.pub_hex),
        encContacts: asText(r.enc_contacts),
        iv: asText(r.iv),
        updatedAt: asNumber(r.updated_at),
    }
}

function mcpApiKeyRow(r: SqlRow): McpApiKeyRow {
    const scope = asText(r.scope) === "full" ? "full" : "draft"
    return {
        keyHash: asText(r.key_hash),
        keyPrefix: asText(r.key_prefix),
        pubHex: asText(r.pub_hex),
        label: asText(r.label),
        scope,
        agentWif: r.agent_wif === null || r.agent_wif === undefined ? null : asText(r.agent_wif),
        createdAt: asNumber(r.created_at),
        lastUsedAt: r.last_used_at === null || r.last_used_at === undefined ? null : asNumber(r.last_used_at),
    }
}

function assertRecord(rec: JournalRecord): void {
    if (!rec.txid || parseJournalRecord(JSON.stringify(rec)) === null) throw new Error("invalid journal record")
}

function blockRow(row: SqlRow): MockBlockRow {
    return {
        height: asNumber(row.height),
        hash: asText(row.hash),
        header: asBytes(row.header),
        merkle: asText(row.merkle),
        time: asNumber(row.time),
        nonce: asNumber(row.nonce),
        txids: JSON.parse(asText(row.txids)) as string[],
    }
}
