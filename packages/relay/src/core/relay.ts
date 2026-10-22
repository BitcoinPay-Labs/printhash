// リレーの中核（SPEC §7）。アンカーの予約、Tx1/Tx2 の検査、資金追加と署名、永続する送信の状態機械、照合、
// プールの管理。Go の pool の mutex で守っていた区間は、ここでは await を挟まない同期の処理にして守る

import type { TxIn, TxOut, TxSkeleton } from "@printhash/bsc"
import { serializeTx, toHex } from "@printhash/bsc"
import {
    type ForeignInput,
    type JournalInput,
    type JournalRecord,
    JournalState,
    type RelayDb,
    retainJournal,
} from "@printhash/db"
import type { RelayConfig } from "@printhash/env"
import { conflictWith, ErrorCode, RelayError } from "@printhash/error"
import type { Logger } from "@printhash/log"
import type { SponsorKey } from "../keys"
import type { Limiter } from "../ratelimit"
import { p2pkhUnlockingScript } from "../sign"
import {
    buildEF,
    FINAL_SEQUENCE,
    inputOutpointKey,
    type PrevOut,
    parseStrict,
    responseClientPartHash,
    TxRuleError,
    txidHex,
    validateContract,
    validateParent,
    validateResponse,
    verifyInput,
} from "../txrules"
import type { ArcClient } from "../upstream/arc"
import { isNotFound } from "../upstream/errors"
import type { Outcome, SpentInfo, WocClient } from "../upstream/woc"
import {
    bytesOfHex,
    type Clock,
    type Ctx,
    detached,
    internalTxid,
    KeyedLock,
    outpointKey,
    parseOutpoint,
    type Random,
    randomId,
    shortErr,
    utcDayStart,
    withTimeout,
} from "../util"
import { type Entry, entryFromRow, Ledger, type MutableRecord, newEntry } from "./ledger"
import { Reader, upstreamErr } from "./reader"

export interface Timing {
    /** 照合の間隔（SPEC §7.2.1 (5)） */
    readonly reconcileMs: number
    readonly wocResendAfterMs: number
    readonly unspentRefreshMs: number
    readonly seenRecheckMs: number
    readonly compactMs: number
    /** 24 時間以上 */
    readonly retentionMs: number
    readonly reservationTtlMs: number
    /** 1 回の送信（ARC + WoC）の全体の期限 */
    readonly broadcastLimitMs: number
}

export const DEFAULT_TIMING: Timing = {
    reconcileMs: 30_000,
    wocResendAfterMs: 120_000,
    unspentRefreshMs: 300_000,
    seenRecheckMs: 120_000,
    compactMs: 6 * 3_600_000,
    retentionMs: 48 * 3_600_000,
    reservationTtlMs: 600_000,
    broadcastLimitMs: 45_000,
}

/** クライアントごとの未使用の予約の上限 */
export const MAX_RESERVATIONS_PER_CLIENT = 3
/** POST /v1/responses のマーカーの使用確認の期限 */
const SPENT_CHECK_TIMEOUT_MS = 20_000

/** P2PKH の解除スクリプトの最大: push(73) + push(33) */
export const P2PKH_UNLOCK_MAX = 1 + 73 + 1 + 33
/** 8（金額）+ 1（長さ）+ 25（P2PKH） */
const CHANGE_OUTPUT_SIZE = 34
/** 32 + 4 + 1 + 4 */
const EMPTY_INPUT_SIZE = 41

function varintLen(n: number): number {
    if (n < 0xfd) return 1
    if (n <= 0xffff) return 3
    if (n <= 0xffffffff) return 5
    return 9
}

/** ceil(size/1000 · rate)（rate は sat/kB の整数） */
export function fee(size: number, ratePerKb: number): number {
    return Math.floor((size * ratePerKb + 999) / 1000)
}

export interface Utxo {
    readonly op: string
    readonly txid: string
    readonly vout: number
    readonly sats: number
    readonly anchor: boolean
    readonly added: number
}

interface Reservation {
    readonly id: string
    readonly anchor: Utxo
    /** 再起動前の予約は "" */
    readonly client: string
    readonly expires: number
    inUse: boolean
}

interface ReleaseItem {
    readonly op: string
    readonly srcTxid: string
    readonly vout: number
    readonly sats: number
    attempts: number
}

interface MutableTx {
    version: number
    inputs: TxIn[]
    outputs: TxOut[]
    lockTime: number
}

interface FundRequest {
    readonly kind: "contract" | "response" | "fanout"
    readonly tx: MutableTx
    /** tx に既にあるスポンサーの入力（Tx1 のアンカー） */
    readonly owned: readonly Utxo[]
    /** リレーのものでない入力（Tx2 のマーカー）の元の出力。値はリレーが取得した親から */
    readonly foreign: ReadonlyMap<string, PrevOut>
    readonly parentDepth: number
    readonly client: string
    readonly idemKey: string
    readonly clientPartHash: string
    readonly resv: Reservation | null
}

interface Selection {
    readonly sel: Utxo[]
    change: number
    withChange: boolean
    fee: number
    estSize: number
    spend: number
    depth: number
}

interface BcResult {
    state: JournalState
    unknown: boolean
    spendingTxid: string
    detail: string
    wocSeen: boolean
}

export interface SubmitResult {
    readonly txid: string
    readonly rawTx: string
    readonly state: "SEEN" | "SUBMITTED"
}

export interface ReserveResult {
    readonly reservationId: string
    readonly anchor: {
        readonly txid: string
        readonly vout: number
        readonly satoshis: number
        readonly lockingScriptHex: string
    }
    /** UNIX 秒 */
    readonly expiresAt: number
}

export interface HealthResult {
    readonly network: "test" | "mock"
    readonly sponsorAddress: string
    readonly balanceSat: number
    readonly feeSatPerKb: number
    readonly maxPayloadBytes: number
    readonly maxResponsePayloadBytes: number
}

export interface FanoutResult {
    readonly txid: string
    readonly state: JournalState
    readonly anchors: number
    readonly funding: number
    readonly unknown?: boolean
}

export class NothingToDoError extends Error {
    constructor() {
        super("pool is above its minimums; nothing to fan out")
        this.name = "NothingToDoError"
    }
}

export interface RelayDeps {
    readonly config: RelayConfig
    readonly key: SponsorKey
    readonly db: RelayDb
    readonly woc: WocClient
    readonly arc: ArcClient
    readonly limiter: Limiter
    readonly logger: Logger
    readonly now: Clock
    readonly random: Random
    readonly timing?: Partial<Timing>
}

export interface StartOptions {
    /** 照合と自動のファンアウトを止める（一度きりの処理やテスト用） */
    readonly noLoops?: boolean
}

const META_LAST_COMPACT = "relay.lastCompact"

function stateRank(s: JournalState): number {
    switch (s) {
        case JournalState.Signed:
            return 0
        case JournalState.Submitted:
        case JournalState.Conflict:
            return 1
        case JournalState.Seen:
            return 2
        case JournalState.Mined:
            return 3
        default:
            return -1
    }
}

export class Relay {
    readonly cfg: RelayConfig
    readonly key: SponsorKey
    readonly db: RelayDb
    readonly woc: WocClient
    readonly arc: ArcClient
    readonly limiter: Limiter
    readonly log: Logger
    readonly now: Clock
    readonly random: Random
    readonly timing: Timing
    readonly reader: Reader

    readonly avail = new Map<string, Utxo>()
    private readonly inflight = new Map<string, Utxo>()
    /** 台帳にない Tx について、WoC が承認済み（深さ 0）と答えたか */
    readonly extConfirmed = new Map<string, boolean>()
    private readonly resv = new Map<string, Reservation>()
    readonly led = new Ledger()
    private readonly pendingRelease = new Map<string, ReleaseItem>()
    /** この起動中に FAILED になった txid。圧縮で記録が消えても、その出力をプールに入れない */
    private readonly dead = new Set<string>()
    private fanoutBusy = false
    private lastRefresh = 0
    private lastCompact: number
    /** 選んだがまだジャーナルにない支出（1 日の上限に数える） */
    private inflightSpend = 0
    private readonly keyLocks = new KeyedLock()
    private started = false
    private loops = false
    private closed = false
    private readonly background = new Set<Promise<unknown>>()

    constructor(d: RelayDeps) {
        this.cfg = d.config
        this.key = d.key
        this.db = d.db
        this.woc = d.woc
        this.arc = d.arc
        this.limiter = d.limiter
        this.log = d.logger
        this.now = d.now
        this.random = d.random
        this.timing = { ...DEFAULT_TIMING, ...d.timing }
        this.reader = new Reader(this)
        for (const row of this.db.loadJournal()) this.led.add(entryFromRow(row.record, row.raw))
        for (const t of this.db.listDead()) this.dead.add(t)
        for (const p of this.db.listPendingReleases()) {
            this.pendingRelease.set(p.outpoint, {
                op: p.outpoint,
                srcTxid: p.srcTxid,
                vout: p.vout,
                sats: p.sats,
                attempts: p.attempts,
            })
        }
        const now = this.now()
        for (const r of this.db.listReservations()) {
            const op = outpointKey(r.txid, r.vout)
            if (r.expiresAt <= now || this.led.spentBy.has(op)) {
                this.db.deleteReservation(r.id)
                continue
            }
            this.resv.set(r.id, {
                id: r.id,
                anchor: this.newUtxo(r.txid, r.vout, r.sats),
                client: "",
                expires: r.expiresAt,
                inUse: false,
            })
        }
        const lc = Number(this.db.getMeta(META_LAST_COMPACT) ?? "")
        this.lastCompact = Number.isFinite(lc) && lc > 0 ? lc : now
    }

    get sponsorAddress(): string {
        return this.key.address
    }

    get isStarted(): boolean {
        return this.started
    }

    // ------------------------------------------------------------------ 起動

    /**
     * SPEC §7.2.1 (2)(7) の起動の手順。ARC の GET /v1/policy が 200 であること、ジャーナルの圧縮、
     * WoC の unspent とジャーナルからのプールの再構築、照合の再開
     */
    async start(ctx: Ctx, so: StartOptions = {}): Promise<void> {
        try {
            await this.arc.policy(withTimeout(ctx, 20_000, this.now))
        } catch (e) {
            throw new Error(`ARC policy check failed (startup requires GET /v1/policy == 200): ${shortErr(e)}`)
        }
        try {
            this.compact()
        } catch (e) {
            this.log.warn("journal compaction failed", { err: shortErr(e) })
        }
        let lastErr: unknown = null
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                await this.refreshUnspent(ctx, true)
                lastErr = null
                break
            } catch (e) {
                lastErr = e
                await new Promise((r) => setTimeout(r, (attempt + 1) * 1000))
            }
        }
        if (lastErr !== null) throw new Error(`rebuilding the UTXO pool from WhatsOnChain failed: ${shortErr(lastErr)}`)
        this.addAllChange()
        this.started = true
        this.loops = !so.noLoops
        const [a, f] = this.poolCounts()
        this.log.info("pool rebuilt", { anchors: a, funding: f, spentToday: this.spentToday() })
    }

    close(): void {
        this.closed = true
        this.loops = false
    }

    /** バックグラウンドの処理（ファンアウト）がすべて終わるまで待つ（テスト用） */
    async idle(): Promise<void> {
        while (this.background.size > 0) await Promise.allSettled([...this.background])
    }

    private spawn(fn: () => Promise<unknown>): void {
        const p = fn().catch((e) => this.log.warn("background task failed", { err: shortErr(e) }))
        this.background.add(p)
        void p.finally(() => this.background.delete(p))
    }

    // ------------------------------------------------------------------ 状態

    health(): HealthResult {
        let bal = 0
        for (const u of this.avail.values()) bal += u.sats
        for (const r of this.resv.values()) bal += r.anchor.sats
        return {
            network: this.cfg.network,
            sponsorAddress: this.key.address,
            balanceSat: bal,
            feeSatPerKb: this.cfg.feeSatPerKb,
            maxPayloadBytes: this.cfg.maxPayloadBytes,
            maxResponsePayloadBytes: this.cfg.maxResponsePayloadBytes,
        }
    }

    /** 使える [アンカー, 資金] の数 */
    poolCounts(): [number, number] {
        let a = 0
        let f = 0
        for (const u of this.avail.values()) {
            if (u.anchor) a++
            else f++
        }
        return [a, f]
    }

    /** 今日（UTC）の支出。ジャーナルの FAILED 以外から数える */
    spentToday(): number {
        const start = utcDayStart(this.now())
        let s = 0
        for (const e of this.led.byTxid.values()) {
            if (e.rec.state !== JournalState.Failed && e.rec.createdAt >= start) s += e.rec.spendSat
        }
        return s
    }

    journalState(txid: string): JournalState | null {
        return this.led.byTxid.get(txid)?.rec.state ?? null
    }

    reservationCount(): number {
        return this.resv.size
    }

    pendingReleaseCount(): number {
        return this.pendingRelease.size
    }

    // ------------------------------------------------------------------ プール

    private newUtxo(txid: string, vout: number, sats: number): Utxo {
        return {
            op: outpointKey(txid, vout),
            txid,
            vout,
            sats,
            anchor: sats === this.cfg.anchorSats,
            added: this.now(),
        }
    }

    private isTracked(op: string): boolean {
        if (this.avail.has(op) || this.inflight.has(op)) return true
        for (const r of this.resv.values()) if (r.anchor.op === op) return true
        return false
    }

    /** SEEN か MINED になった記録のお釣りをプールに入れる（SPEC §7.2.1 (6)） */
    private addChange(e: Entry): void {
        if (e.changeAdded || (e.rec.state !== JournalState.Seen && e.rec.state !== JournalState.Mined)) return
        e.changeAdded = true
        for (const op of e.rec.changeOutpoints) {
            const o = parseOutpoint(op)
            if (o === null || o.vout >= e.outSats.length) continue
            if (this.led.spentBy.has(op) || this.isTracked(op)) continue
            this.avail.set(op, this.newUtxo(e.rec.txid, o.vout, e.outSats[o.vout]!))
        }
    }

    private addAllChange(): void {
        for (const e of this.led.byTxid.values()) this.addChange(e)
    }

    /**
     * WoC の GET /address/{addr}/unspent/all をプールに合わせる。メモリプールで使用済みのものと、FAILED 以外の
     * ジャーナルの予約入力は除く（SPEC §7.2.1 (7)）
     */
    async refreshUnspent(ctx: Ctx, startup: boolean): Promise<void> {
        const items = await this.woc.unspent(withTimeout(ctx, 60_000, this.now), "internal", this.key.address)
        this.lastRefresh = this.now()
        const listed = new Set<string>()
        for (const it of items) {
            const op = outpointKey(it.txHash, it.txPos)
            listed.add(op)
            if (!this.led.byTxid.has(it.txHash)) this.extConfirmed.set(it.txHash, it.height > 0)
            if (it.isSpentInMempoolTx) continue
            if (this.led.spentBy.has(op)) continue
            const e = this.led.byTxid.get(it.txHash)
            // ジャーナルの Tx のお釣りは SEEN/MINED になってから（FAILED のものは入れない）
            if (e && e.rec.state !== JournalState.Seen && e.rec.state !== JournalState.Mined) continue
            if (this.dead.has(it.txHash)) continue
            if (this.isTracked(op)) continue
            if (this.pendingRelease.has(op)) this.deletePending(op)
            this.avail.set(op, this.newUtxo(it.txHash, it.txPos, it.value))
        }
        if (startup) return
        // WoC がもう返さない出力を捨てる。親を WoC が確実に知っている（外部か MINED）ときだけ
        for (const [op, u] of this.avail) {
            if (listed.has(op)) continue
            const e = this.led.byTxid.get(u.txid)
            if ((!e || e.rec.state === JournalState.Mined) && this.now() - u.added > 60_000) this.avail.delete(op)
        }
    }

    /** 種類の合う使える UTXO。深さの上限内のものを、承認済みから、深さの浅い順、金額の大きい順に */
    private candidates(anchor: boolean, extraDepth: number): { list: Utxo[]; depths: Map<string, number> } {
        const memo = new Map<string, number>()
        const cs: { u: Utxo; d: number }[] = []
        for (const u of this.avail.values()) {
            if (u.anchor !== anchor) continue
            const d = this.led.depth(u.txid, this.extConfirmed, memo)
            if (d + 1 > this.cfg.maxUnconfirmedDepth || extraDepth + 1 > this.cfg.maxUnconfirmedDepth) continue
            cs.push({ u, d })
        }
        cs.sort((a, b) => {
            if (a.d !== b.d) return a.d - b.d
            if (!anchor && a.u.sats !== b.u.sats) return b.u.sats - a.u.sats
            return a.u.op < b.u.op ? -1 : a.u.op > b.u.op ? 1 : 0
        })
        const depths = new Map<string, number>()
        for (const c of cs) depths.set(c.u.op, c.d)
        return { list: cs.map((c) => c.u), depths }
    }

    // ------------------------------------------------------------------ 予約

    /** POST /v1/contracts/reserve */
    reserve(client: string): ReserveResult {
        this.sweepReservations()
        let n = 0
        for (const r of this.resv.values()) if (r.client === client) n++
        if (n >= MAX_RESERVATIONS_PER_CLIENT) {
            throw new RelayError(
                ErrorCode.RateLimited,
                `at most ${MAX_RESERVATIONS_PER_CLIENT} unused reservations per client`,
            )
        }
        const { list } = this.candidates(true, 0)
        const u = list[0]
        if (u === undefined) {
            this.maybeFanout()
            throw new RelayError(ErrorCode.NoFunds, "no anchor available; try again shortly")
        }
        this.avail.delete(u.op)
        const rv: Reservation = {
            id: randomId(this.random),
            anchor: u,
            client,
            expires: this.now() + this.timing.reservationTtlMs,
            inUse: false,
        }
        this.resv.set(rv.id, rv)
        this.db.putReservation({ id: rv.id, txid: u.txid, vout: u.vout, sats: u.sats, expiresAt: rv.expires })
        this.maybeFanout()
        return {
            reservationId: rv.id,
            anchor: { txid: u.txid, vout: u.vout, satoshis: u.sats, lockingScriptHex: toHex(this.key.lockScript) },
            expiresAt: Math.floor(rv.expires / 1000),
        }
    }

    private dropReservation(id: string): void {
        this.resv.delete(id)
        this.db.deleteReservation(id)
    }

    /** 期限切れで使用中でない予約をプールに戻す */
    sweepReservations(): void {
        const now = this.now()
        for (const [id, rv] of this.resv) {
            if (!rv.inUse && now >= rv.expires) {
                this.dropReservation(id)
                if (!this.led.spentBy.has(rv.anchor.op)) this.avail.set(rv.anchor.op, rv.anchor)
            }
        }
    }

    // ------------------------------------------------------------------ ジャーナル

    /** 記録の現在の状態を書く（生 Tx は最初の記録にだけある） */
    private persist(e: Entry): void {
        try {
            this.db.updateJournal(e.rec)
        } catch (err) {
            this.log.error("journal append failed", { txid: e.rec.txid, err: shortErr(err) })
        }
    }

    private deletePending(op: string): void {
        this.pendingRelease.delete(op)
        this.db.deletePendingRelease(op)
    }

    /**
     * e を FAILED にし、その出力を使う子孫もすべて FAILED にする。出力をプールから除き、予約入力は WoC が未使用と
     * 答えたら戻すように予定する（SPEC §7.2.1 (6)）
     */
    failEntry(e: Entry, reason: string): void {
        if (e.rec.state === JournalState.Failed) return
        this.log.warn("transaction failed", { kind: e.rec.kind, txid: e.rec.txid, reason })
        const descendants: Entry[] = []
        for (let vout = 0; vout < e.outSats.length; vout++) {
            const op = outpointKey(e.rec.txid, vout)
            const s = this.led.spentBy.get(op)
            if (s) {
                const d = this.led.byTxid.get(s.txid)
                if (d) descendants.push(d)
            }
            this.avail.delete(op)
            this.inflight.delete(op)
            for (const [id, rv] of this.resv) if (rv.anchor.op === op) this.dropReservation(id)
            if (this.pendingRelease.has(op)) this.deletePending(op)
        }
        this.led.dropSpends(e)
        this.dead.add(e.rec.txid)
        this.db.addDead(e.rec.txid)
        e.rec.state = JournalState.Failed
        e.rec.updatedAt = this.now()
        this.persist(e)
        for (const inp of e.rec.reservedInputs) {
            const o = parseOutpoint(inp.outpoint)
            if (o === null || this.dead.has(o.txid)) continue
            const item: ReleaseItem = {
                op: inp.outpoint,
                srcTxid: o.txid,
                vout: o.vout,
                sats: inp.satoshis,
                attempts: 0,
            }
            this.pendingRelease.set(inp.outpoint, item)
            this.db.putPendingRelease({
                outpoint: item.op,
                srcTxid: item.srcTxid,
                vout: item.vout,
                sats: item.sats,
                attempts: 0,
            })
        }
        for (const d of descendants) this.failEntry(d, `ancestor ${e.rec.txid} failed`)
    }

    /** FAILED になった Tx の予約入力を、WoC が未使用（404）と答えたらプールに戻す */
    async processReleases(ctx: Ctx): Promise<void> {
        for (const it of [...this.pendingRelease.values()]) {
            const src = this.led.byTxid.get(it.srcTxid)
            const wait =
                src !== undefined && src.rec.state !== JournalState.Seen && src.rec.state !== JournalState.Mined
            const dead = this.dead.has(it.srcTxid) || src?.rec.state === JournalState.Failed
            if (dead) this.deletePending(it.op)
            if (dead || wait) continue
            let info: SpentInfo | null = null
            let error: unknown = null
            try {
                info = await this.woc.spent(ctx, "internal", it.srcTxid, it.vout)
            } catch (e) {
                error = e
            }
            if (!this.pendingRelease.has(it.op)) continue
            if (error === null && info === null) {
                this.deletePending(it.op)
                if (!this.led.spentBy.has(it.op) && !this.isTracked(it.op)) {
                    this.avail.set(it.op, this.newUtxo(it.srcTxid, it.vout, it.sats))
                    this.log.info("input returned to pool", { outpoint: it.op })
                }
            } else if (error === null) {
                this.deletePending(it.op)
            } else {
                it.attempts++
                if (isNotFound(error) && it.attempts >= 10) this.deletePending(it.op)
                else
                    this.db.putPendingRelease({
                        outpoint: it.op,
                        srcTxid: it.srcTxid,
                        vout: it.vout,
                        sats: it.sats,
                        attempts: it.attempts,
                    })
            }
        }
    }

    // ------------------------------------------------------------------ 資金追加と署名

    /**
     * 資金入力を選び、末尾に足す（お釣りも 0〜1 個、末尾に）。並べ替えない。スポンサーの入力を SIGHASH_ALL|FORKID で
     * 署名し、全入力を厳格なフラグで実行し直し、SIGNED の記録を書く。すべて同期で、途中にネットワーク I/O はない
     */
    private fundSignJournal(fr: FundRequest): Entry {
        const s = this.selectFunding(fr)
        const rollback = (): void => {
            this.inflightSpend -= s.spend
            for (const u of s.sel) {
                this.inflight.delete(u.op)
                if (!this.led.spentBy.has(u.op)) this.avail.set(u.op, u)
            }
            if (fr.resv) fr.resv.inUse = false
            if (fr.client !== "") this.limiter.returnBytes(fr.client, s.estSize)
        }
        const fail = (code: ErrorCode, msg: string): never => {
            rollback()
            throw new RelayError(code, msg)
        }

        const tx = fr.tx
        for (const u of s.sel) {
            tx.inputs.push({
                prevTxid: internalTxid(u.txid),
                prevVout: u.vout,
                unlockingScript: new Uint8Array(0),
                sequence: FINAL_SEQUENCE,
            })
        }
        if (s.withChange) tx.outputs.push({ satoshis: s.change, lockingScript: this.key.lockScript.slice() })

        const owned = new Map<string, Utxo>()
        for (const u of fr.owned) owned.set(u.op, u)
        for (const u of s.sel) owned.set(u.op, u)
        const ownedIdx: number[] = []
        const prevOuts: PrevOut[] = []
        tx.inputs.forEach((inp, i) => {
            const op = inputOutpointKey(inp)
            const u = owned.get(op)
            if (u) {
                prevOuts.push({ satoshis: u.sats, lockingScript: this.key.lockScript })
                ownedIdx.push(i)
                return
            }
            const fo = fr.foreign.get(op)
            if (fo) {
                prevOuts.push(fo)
                return
            }
            fail(ErrorCode.BroadcastFailed, "internal error: input without source output")
        })
        try {
            const unsigned: TxSkeleton = { ...tx, inputs: tx.inputs.slice() }
            for (const i of ownedIdx) {
                tx.inputs[i] = {
                    ...tx.inputs[i]!,
                    unlockingScript: p2pkhUnlockingScript(unsigned, i, prevOuts[i]!, this.key),
                }
            }
        } catch {
            fail(ErrorCode.BroadcastFailed, "internal signing error")
        }
        for (let i = 0; i < tx.inputs.length; i++) {
            try {
                verifyInput(tx, i, prevOuts[i]!)
            } catch (err) {
                const msg = err instanceof TxRuleError ? err.message : String(err)
                if (fr.foreign.has(inputOutpointKey(tx.inputs[i]!)))
                    fail(ErrorCode.ScriptFailed, `script verification failed after funding: ${msg}`)
                fail(ErrorCode.BroadcastFailed, `internal error: signed transaction failed verification: ${msg}`)
            }
        }
        const raw = serializeTx(tx)
        if (raw.length > s.estSize) fail(ErrorCode.BroadcastFailed, "internal error: size estimate exceeded")
        const txid = txidHex(raw)

        const inputs: JournalInput[] = ownedIdx.map((i) => {
            const op = inputOutpointKey(tx.inputs[i]!)
            return { outpoint: op, satoshis: owned.get(op)!.sats }
        })
        const lockHex = toHex(this.key.lockScript)
        const change: string[] = []
        tx.outputs.forEach((o, i) => {
            if (toHex(o.lockingScript) === lockHex) change.push(outpointKey(txid, i))
        })
        const parents = [...new Set(tx.inputs.map((i) => parseOutpoint(inputOutpointKey(i))!.txid))].sort()
        const foreign: ForeignInput[] = [...fr.foreign].map(([op, fo]) => ({
            outpoint: op,
            satoshis: fo.satoshis,
            scriptHex: toHex(fo.lockingScript),
        }))
        const now = this.now()
        const rec: JournalRecord = {
            txid,
            kind: fr.kind,
            reservedInputs: inputs,
            changeOutpoints: change,
            parentTxids: parents,
            idemKey: fr.idemKey !== "" ? fr.idemKey : `F${txid}`,
            state: JournalState.Signed,
            updatedAt: now,
            createdAt: now,
            ...(fr.clientPartHash !== "" ? { clientPartHash: fr.clientPartHash } : {}),
            spendSat: s.spend,
            feeSat: s.fee,
            ...(foreign.length > 0 ? { foreignInputs: foreign } : {}),
            depth: s.depth,
        }

        if (fr.resv && this.resv.get(fr.resv.id) !== fr.resv) {
            fail(ErrorCode.ReservationInvalid, "reservation was invalidated")
        }
        try {
            this.db.insertJournal(rec, raw)
        } catch (err) {
            this.log.error("journal append failed", { txid, err: shortErr(err) })
            fail(ErrorCode.BroadcastFailed, "journal unavailable; nothing was broadcast")
        }
        const e = newEntry(rec, raw, tx)
        this.led.add(e)
        // 支出は inflight から台帳へ同時に移る。二重にも数えず、取りこぼしもしない
        this.inflightSpend -= s.spend
        for (const u of s.sel) this.inflight.delete(u.op)
        if (fr.resv) this.dropReservation(fr.resv.id)
        return e
    }

    /** 資金入力を選ぶ。深さの上限、1 日の支出上限、クライアントごとのバイト数の枠を当て、選んだものを inflight に移す */
    private selectFunding(fr: FundRequest): Selection {
        if (fr.resv) {
            const cur = this.resv.get(fr.resv.id)
            if (cur !== fr.resv || fr.resv.inUse || this.now() >= fr.resv.expires) {
                throw new RelayError(ErrorCode.ReservationInvalid, "reservation is unknown, expired or already used")
            }
        }
        const memo = new Map<string, number>()
        let baseDepth = fr.parentDepth
        for (const u of fr.owned) baseDepth = Math.max(baseDepth, this.led.depth(u.txid, this.extConfirmed, memo))
        if (baseDepth + 1 > this.cfg.maxUnconfirmedDepth) {
            throw new RelayError(ErrorCode.NoFunds, "unconfirmed ancestry too deep; retry after the next block")
        }
        const { list: cands, depths } = this.candidates(false, baseDepth)

        let ownedIn = 0
        let foreignIn = 0
        let outSum = 0
        let sponsorOut = 0
        const lockHex = toHex(this.key.lockScript)
        for (const u of fr.owned) ownedIn += u.sats
        for (const fo of fr.foreign.values()) foreignIn += fo.satoshis
        for (const o of fr.tx.outputs) {
            outSum += o.satoshis
            if (toHex(o.lockingScript) === lockHex) sponsorOut += o.satoshis
        }
        const nIn0 = fr.tx.inputs.length
        const nOut0 = fr.tx.outputs.length
        const base = serializeTx(fr.tx).length
        const ownedUnsigned = fr.owned.length
        const rate = this.cfg.feeSatPerKb

        const s: Selection = { sel: [], change: 0, withChange: false, fee: 0, estSize: 0, spend: 0, depth: 0 }
        let selSum = 0
        let next = 0
        for (;;) {
            const nIn = nIn0 + s.sel.length
            const size =
                base +
                EMPTY_INPUT_SIZE * s.sel.length +
                (varintLen(nIn) - varintLen(nIn0)) +
                P2PKH_UNLOCK_MAX * (ownedUnsigned + s.sel.length)
            const sizeCh = size + CHANGE_OUTPUT_SIZE + (varintLen(nOut0 + 1) - varintLen(nOut0))
            const inSum = ownedIn + foreignIn + selSum
            const feeCh = fee(sizeCh, rate)
            const feeNo = fee(size, rate)
            if (inSum >= outSum + feeCh + 1) {
                s.withChange = true
                s.change = inSum - outSum - feeCh
                s.fee = feeCh
                s.estSize = sizeCh
                break
            }
            if (inSum >= outSum + feeNo) {
                s.fee = inSum - outSum
                s.estSize = size
                break
            }
            const u = cands[next]
            if (u === undefined) throw new RelayError(ErrorCode.NoFunds, "insufficient relay funds")
            next++
            s.sel.push(u)
            selSum += u.sats
            baseDepth = Math.max(baseDepth, depths.get(u.op) ?? 0)
        }
        s.depth = baseDepth + 1
        const back = sponsorOut + s.change
        if (ownedIn + selSum > back) s.spend = ownedIn + selSum - back
        if (this.spentToday() + this.inflightSpend + s.spend > this.cfg.dailySpendCapSat) {
            throw new RelayError(ErrorCode.NoFunds, "daily spend cap reached")
        }
        if (fr.client !== "" && !this.limiter.takeBytes(fr.client, s.estSize)) {
            throw new RelayError(ErrorCode.RateLimited, "funded-bytes quota exceeded for this client")
        }
        this.inflightSpend += s.spend
        for (const u of s.sel) {
            this.avail.delete(u.op)
            this.inflight.set(u.op, u)
        }
        if (fr.resv) fr.resv.inUse = true
        return s
    }

    // ------------------------------------------------------------------ 送信

    /** ジャーナルの記録から EF の本文を作り直す。全入力に元の出力がなければ失敗 */
    private efFor(e: Entry): Uint8Array {
        const tx = parseStrict(e.raw)
        const owned = new Map(e.rec.reservedInputs.map((i) => [i.outpoint, i.satoshis]))
        const foreign = new Map((e.rec.foreignInputs ?? []).map((f) => [f.outpoint, f]))
        const prevOuts: PrevOut[] = tx.inputs.map((inp) => {
            const op = inputOutpointKey(inp)
            const sats = owned.get(op)
            if (sats !== undefined) return { satoshis: sats, lockingScript: this.key.lockScript }
            const f = foreign.get(op)
            if (f) return { satoshis: f.satoshis, lockingScript: bytesOfHex(f.scriptHex) }
            throw new Error("previous output missing")
        })
        return buildEF(tx, prevOuts)
    }

    /**
     * ジャーナルの Tx を送る（毎回同じバイト列）。まず ARC、SUBMITTED か結果不明なら WoC にも送り、得た状態を当てる
     */
    async broadcast(ctx: Ctx, e: Entry): Promise<BcResult> {
        const c = withTimeout(ctx, this.timing.broadcastLimitMs, this.now)
        const txid = e.rec.txid
        let ef: Uint8Array
        try {
            ef = this.efFor(e)
        } catch (err) {
            const res: BcResult = {
                state: JournalState.Failed,
                unknown: false,
                spendingTxid: "",
                detail: `cannot build EF body: ${shortErr(err)}`,
                wocSeen: false,
            }
            this.applyResult(e, res)
            return res
        }
        const arc = await this.arc.broadcast(c, txid, ef)
        const res: BcResult = {
            state: JournalState.Submitted,
            unknown: false,
            spendingTxid: "",
            detail: arc.detail,
            wocSeen: false,
        }
        switch (arc.state) {
            case "SEEN":
                res.state = JournalState.Seen
                break
            case "MINED":
                res.state = JournalState.Mined
                break
            case "CONFLICT":
                res.state = JournalState.Conflict
                res.spendingTxid = arc.competingTxid ?? ""
                break
            case "FAILED":
                res.state = JournalState.Failed
                break
            default: {
                const woc = await this.woc.broadcast(c, txid, toHex(e.raw))
                if (woc.state === "SUBMITTED") {
                    res.state = JournalState.Submitted
                    if (woc.detail === "txn-already-known") res.wocSeen = true
                } else if (woc.state === "CONFLICT") {
                    res.state = JournalState.Conflict
                    res.detail = woc.detail
                } else {
                    res.state = JournalState.Submitted
                    res.unknown = arc.state === "UNKNOWN"
                    if (res.unknown) res.detail = `ARC: ${arc.detail}; WoC: ${woc.detail}`
                }
            }
        }
        if (res.state === JournalState.Conflict && res.spendingTxid === "")
            res.spendingTxid = await this.lookupSpender(c, e)
        this.applyResult(e, res)
        this.log.info("broadcast", { kind: e.rec.kind, txid, state: res.state, unknown: res.unknown })
        return res
    }

    /** 競合した最初の入力（応答ならマーカー、契約ならアンカー）の使用 Tx を WoC で探す（できる範囲で） */
    private async lookupSpender(ctx: Ctx, e: Entry): Promise<string> {
        const first = e.inputs[0]
        const o = first ? parseOutpoint(first) : null
        if (o === null) return ""
        try {
            const info = await this.woc.spent(withTimeout(ctx, 10_000, this.now), "internal", o.txid, o.vout)
            if (info === null || info.txid === e.rec.txid) return ""
            return info.txid
        } catch {
            return ""
        }
    }

    private applyResult(e: Entry, res: BcResult): void {
        this.applyState(e, res.state, res.spendingTxid, res.unknown, res.wocSeen, res.detail)
    }

    /** e を st に進める。後退させない（SEEN/MINED を後の SUBMITTED や古い CONFLICT で下げない） */
    applyState(e: Entry, st: JournalState, spending: string, unknown: boolean, wocSeen: boolean, detail: string): void {
        if (e.rec.state === JournalState.Failed) return
        if (st === JournalState.Failed) {
            this.failEntry(e, detail)
            return
        }
        let changed = false
        const now = this.now()
        if ((e.rec.submittedAt ?? 0) === 0 && st !== JournalState.Signed) {
            e.rec.submittedAt = now
            changed = true
        }
        if (wocSeen && !e.rec.wocSeen) {
            e.rec.wocSeen = true
            changed = true
        }
        const cur = e.rec.state
        if (st === cur) {
            // 変化なし
        } else if (st === JournalState.Conflict && (cur === JournalState.Seen || cur === JournalState.Mined)) {
            // 古い競合の答えで SEEN/MINED を下げない
        } else if (stateRank(st) >= stateRank(cur)) {
            e.rec.state = st
            changed = true
        }
        if (e.rec.state === JournalState.Conflict && spending !== "" && e.rec.spendingTxid !== spending) {
            e.rec.spendingTxid = spending
            changed = true
        }
        if (
            (e.rec.unknown ?? false) !== unknown &&
            (e.rec.state === JournalState.Submitted || e.rec.state === JournalState.Signed)
        ) {
            e.rec.unknown = unknown
            changed = true
        }
        if (e.rec.state !== JournalState.Submitted && e.rec.unknown) {
            e.rec.unknown = false
            changed = true
        }
        if (changed) {
            e.rec.updatedAt = now
            this.persist(e)
        }
        this.addChange(e)
    }

    /**
     * クライアントへの答え（SPEC §7.2.1 (4)）。SEEN/MINED/SUBMITTED → 200、FAILED → BROADCAST_FAILED、
     * 結果不明 → その旨の BROADCAST_FAILED、CONFLICT → 409
     */
    private resultFor(e: Entry, res: BcResult | null): SubmitResult {
        const st = e.rec.state
        let unknown = e.rec.unknown ?? false
        if (res !== null) unknown = res.unknown && st === JournalState.Submitted
        switch (st) {
            case JournalState.Seen:
            case JournalState.Mined:
                return { txid: e.rec.txid, rawTx: toHex(e.raw), state: "SEEN" }
            case JournalState.Submitted:
            case JournalState.Signed:
                if (unknown || st === JournalState.Signed) {
                    throw new RelayError(
                        ErrorCode.BroadcastFailed,
                        "broadcast result unknown; resend the identical rawTx later",
                    )
                }
                return { txid: e.rec.txid, rawTx: toHex(e.raw), state: "SUBMITTED" }
            case JournalState.Conflict:
                throw conflictWith(e.rec.spendingTxid ?? "", "a conflicting transaction spends the same input")
            default:
                throw new RelayError(
                    ErrorCode.BroadcastFailed,
                    res !== null && res.detail !== "" ? `broadcast rejected: ${res.detail}` : "broadcast rejected",
                )
        }
    }

    /** 同じクライアント部分の再送への答え。SIGNED/SUBMITTED は同じバイト列で送り直す */
    private async replay(ctx: Ctx, e: Entry): Promise<SubmitResult> {
        const st = e.rec.state
        if (st === JournalState.Signed || st === JournalState.Submitted) {
            const res = await this.broadcast(detached(ctx), e)
            return this.resultFor(e, res)
        }
        return this.resultFor(e, null)
    }

    // ------------------------------------------------------------------ POST /v1/contracts

    /** POST /v1/contracts（SPEC §7.2）。client は IP の HMAC */
    async submitContract(ctx: Ctx, client: string, reservationId: string, raw: Uint8Array): Promise<SubmitResult> {
        let ct: ReturnType<typeof validateContract>
        try {
            ct = validateContract(raw, this.cfg.maxPayloadBytes)
        } catch (e) {
            if (e instanceof RelayError) this.log.info("contract rejected", { code: e.code })
            throw e
        }
        const reject = (e: RelayError): never => {
            this.log.info("contract rejected", { code: e.code, txid: ct.txid })
            throw e
        }
        const unlock = await this.keyLocks.lock(ct.idemKey)
        try {
            const ex = this.led.active(ct.idemKey)
            if (ex) {
                if (ex.rec.clientPartHash !== ct.clientPartHash) {
                    reject(conflictWith(ex.rec.txid, "a different transaction already uses this contract payload"))
                }
                return await this.replay(ctx, ex)
            }
            const rv = this.resv.get(reservationId)
            if (!rv || rv.inUse || this.now() >= rv.expires) {
                reject(new RelayError(ErrorCode.ReservationInvalid, "reservation is unknown, expired or already used"))
            }
            const resv = rv as Reservation
            if (resv.anchor.op !== outpointKey(ct.anchor.txid, ct.anchor.vout)) {
                reject(new RelayError(ErrorCode.ReservationInvalid, "vin0 does not spend the reserved anchor"))
            }
            let e: Entry
            try {
                e = this.fundSignJournal({
                    kind: "contract",
                    tx: { ...ct.tx, inputs: ct.tx.inputs.slice(), outputs: ct.tx.outputs.slice() },
                    owned: [resv.anchor],
                    foreign: new Map(),
                    parentDepth: 0,
                    client,
                    idemKey: ct.idemKey,
                    clientPartHash: ct.clientPartHash,
                    resv,
                })
            } catch (err) {
                if (err instanceof RelayError) reject(err)
                throw err
            }
            const res = await this.broadcast(detached(ctx), e!)
            this.maybeFanout()
            return this.resultFor(e!, res)
        } finally {
            unlock()
        }
    }

    // ------------------------------------------------------------------ POST /v1/responses

    /** POST /v1/responses（SPEC §7.2） */
    async submitResponse(ctx: Ctx, client: string, raw: Uint8Array): Promise<SubmitResult> {
        let rt: ReturnType<typeof validateResponse>
        try {
            rt = validateResponse(raw, this.cfg.maxResponsePayloadBytes)
        } catch (e) {
            if (e instanceof RelayError) this.log.info("response rejected", { code: e.code })
            throw e
        }
        const parentTxid = rt.marker.txid
        const reject = (e: RelayError): never => {
            this.log.info("response rejected", { code: e.code, txid: rt.txid, parent: parentTxid })
            throw e
        }
        const unlock = await this.keyLocks.lock(rt.idemKey)
        try {
            // 1. 台帳: このマーカーに対する FAILED でない応答
            const ex = this.led.active(rt.idemKey)
            if (ex) {
                if (ex.rec.clientPartHash !== rt.clientPartHash) {
                    reject(conflictWith(ex.rec.txid, "the contract already has a different response"))
                }
                return await this.replay(ctx, ex)
            }

            // 2. 親 Tx1: 台帳 → 検証済みキャッシュ → WoC。リレーが資金提供したものに限る
            let parent: ReturnType<typeof validateParent>
            try {
                const parentRaw = await this.reader.rawTx(ctx, parentTxid, "internal", null)
                parent = validateParent(parentRaw, parentTxid, this.key.pub33)
            } catch (e) {
                if (e instanceof RelayError) reject(e)
                throw e
            }

            // 3. リレーが取得した親の出力に対して vin0 を実行する
            const markerOut = parent!.outputs[1]!
            const prev: PrevOut = { satoshis: markerOut.satoshis, lockingScript: markerOut.lockingScript }
            try {
                verifyInput(rt.tx, 0, prev)
            } catch (e) {
                reject(new RelayError(ErrorCode.ScriptFailed, e instanceof Error ? e.message : String(e)))
            }

            // 4. 資金追加の前に使用を確かめる（台帳 + 上流）
            const op = outpointKey(rt.marker.txid, rt.marker.vout)
            const ls = this.led.spentBy.get(op)
            const lEntry = ls ? this.led.byTxid.get(ls.txid) : undefined
            if (lEntry) {
                if (lEntry.rec.clientPartHash === rt.clientPartHash) return await this.replay(ctx, lEntry)
                reject(conflictWith(lEntry.rec.txid, "the contract marker is already spent"))
            }
            let info: SpentInfo | null = null
            try {
                info = await this.woc.spent(
                    withTimeout(ctx, SPENT_CHECK_TIMEOUT_MS, this.now),
                    "internal",
                    parentTxid,
                    1,
                )
            } catch (e) {
                // 404（未使用）か、WoC がまだ親を索引していない 400 なら進む
                if (!isNotFound(e)) reject(upstreamErr(e))
            }
            if (info !== null) {
                const same = await this.sameExternalSpender(ctx, info, rt.clientPartHash)
                if (same) return same
                reject(conflictWith(info.txid, "the contract marker is already spent"))
            }

            // 5. 資金追加・署名・記録・送信
            const pd = this.led.depth(parentTxid, this.extConfirmed, new Map())
            let e: Entry
            try {
                e = this.fundSignJournal({
                    kind: "response",
                    tx: { ...rt.tx, inputs: rt.tx.inputs.slice(), outputs: rt.tx.outputs.slice() },
                    owned: [],
                    foreign: new Map([[op, prev]]),
                    parentDepth: pd,
                    client,
                    idemKey: rt.idemKey,
                    clientPartHash: rt.clientPartHash,
                    resv: null,
                })
            } catch (err) {
                if (err instanceof RelayError) reject(err)
                throw err
            }
            const res = await this.broadcast(detached(ctx), e!)
            this.maybeFanout()
            return this.resultFor(e!, res)
        } finally {
            unlock()
        }
    }

    /** 上流で見つけた使用 Tx が、入力 0・出力 0 に同じクライアント部分を持つなら再送として答える */
    private async sameExternalSpender(ctx: Ctx, info: SpentInfo, clientPart: string): Promise<SubmitResult | null> {
        if (info.vin !== 0) return null
        try {
            const raw = await this.reader.rawTx(ctx, info.txid, "internal", null)
            const tx = parseStrict(raw)
            if (responseClientPartHash(tx, 0) !== clientPart) return null
            return { txid: info.txid, rawTx: toHex(raw), state: "SEEN" }
        } catch {
            return null
        }
    }

    // ------------------------------------------------------------------ 照合

    /**
     * 照合を 1 回行う（SPEC §7.2.1 (5)）。SIGNED を送り直し、SUBMITTED / CONFLICT（と、ときどき SEEN）を ARC と WoC で
     * 確かめ、長く WoC に見えない SUBMITTED を祖先から送り直し、FAILED の入力を戻し、プールを更新し、足りなければ
     * ファンアウトし、ジャーナルを圧縮する
     */
    async reconcileOnce(ctx: Ctx = {}): Promise<void> {
        this.limiter.sweep()
        this.sweepReservations()
        const now = this.now()
        const work: Entry[] = []
        for (const e of this.led.byTxid.values()) {
            const st = e.rec.state
            if (st === JournalState.Signed || st === JournalState.Submitted || st === JournalState.Conflict)
                work.push(e)
            else if (st === JournalState.Seen && now - e.lastChecked >= this.timing.seenRecheckMs) work.push(e)
        }
        work.sort((a, b) => a.rec.createdAt - b.rec.createdAt)
        for (const e of work) {
            if (ctx.signal?.aborted) return
            const st = e.rec.state
            e.lastChecked = this.now()
            if (st === JournalState.Signed) {
                await this.broadcast(ctx, e)
                continue
            }
            await this.checkEntry(ctx, e)
        }
        await this.resendInvisible(ctx)
        await this.processReleases(ctx)
        const refreshDue = this.now() - this.lastRefresh >= this.timing.unspentRefreshMs
        const compactDue = this.now() - this.lastCompact >= this.timing.compactMs || this.hasFailed()
        if (refreshDue) {
            try {
                await this.refreshUnspent(ctx, false)
            } catch (e) {
                this.log.warn("unspent refresh failed", { err: shortErr(e) })
            }
        }
        if (compactDue) {
            try {
                this.compact()
            } catch (e) {
                this.log.warn("journal compaction failed", { err: shortErr(e) })
            }
        }
        this.maybeFanout()
    }

    /** 照合の続きが要るか（SIGNED・SUBMITTED・CONFLICT・SEEN、戻し待ちの入力、使用中の予約がある） */
    hasPendingWork(): boolean {
        if (this.pendingRelease.size > 0 || this.resv.size > 0) return true
        for (const e of this.led.byTxid.values()) {
            if (e.rec.state !== JournalState.Mined && e.rec.state !== JournalState.Failed) return true
        }
        return false
    }

    private hasFailed(): boolean {
        for (const e of this.led.byTxid.values()) if (e.rec.state === JournalState.Failed) return true
        return false
    }

    /** 1 件を ARC と WoC で確かめて結果を当てる */
    private async checkEntry(ctx: Ctx, e: Entry): Promise<void> {
        const txid = e.rec.txid
        const arcR = await this.arc.status(ctx, txid)
        let info: { confirmations: number } | null = null
        try {
            info = await this.woc.txStatus(ctx, "internal", txid)
        } catch {
            info = null
        }
        const wocFound = info !== null
        const arcO: Outcome | null = arcR.found ? arcR.outcome : null
        const mined = (wocFound && info!.confirmations >= 1) || arcO?.state === "MINED"
        const seen = wocFound || arcO?.state === "SEEN"

        let cur = e.rec.state
        let spending = e.rec.spendingTxid ?? ""
        if (mined) this.applyState(e, JournalState.Mined, "", false, wocFound, "")
        else if (seen) this.applyState(e, JournalState.Seen, "", false, wocFound, "")
        else if (arcO?.state === "FAILED") this.failEntry(e, `ARC: ${arcO.txStatus ?? ""} ${arcO.detail}`)
        else if (arcO?.state === "CONFLICT" && cur === JournalState.Submitted)
            this.applyState(e, JournalState.Conflict, arcO.competingTxid ?? "", false, false, "")
        cur = e.rec.state
        if (arcO?.state === "CONFLICT" && arcO.competingTxid) spending = arcO.competingTxid

        if (cur === JournalState.Conflict && spending === "") {
            const found = await this.lookupSpender(ctx, e)
            if (found !== "") {
                spending = found
                this.applyState(e, JournalState.Conflict, found, false, false, "")
            }
        }
        if (cur === JournalState.Conflict && spending !== "") {
            try {
                const ci = await this.woc.txStatus(ctx, "internal", spending)
                if (ci.confirmations >= 1) this.failEntry(e, `competing transaction ${spending} was mined`)
            } catch {
                // 競合 Tx が見つからなければ次の照合で
            }
        }
    }

    /** WoC に 120 秒現れない SUBMITTED を、祖先から順に WoC へ送り直す */
    private async resendInvisible(ctx: Ctx): Promise<void> {
        const now = this.now()
        const cands = new Map<string, Entry>()
        for (const e of this.led.byTxid.values()) {
            if (e.rec.state !== JournalState.Submitted || e.rec.wocSeen || !e.rec.submittedAt) continue
            if (now - e.rec.submittedAt < this.timing.wocResendAfterMs) continue
            if (now - e.lastResendAt < this.timing.wocResendAfterMs) continue
            cands.set(e.rec.txid, e)
        }
        const order: Entry[] = []
        const visited = new Set<string>()
        const visit = (e: Entry): void => {
            if (visited.has(e.rec.txid)) return
            visited.add(e.rec.txid)
            for (const p of e.rec.parentTxids) {
                const pe = cands.get(p)
                if (pe) visit(pe)
            }
            order.push(e)
        }
        for (const e of [...cands.values()].sort((a, b) => a.rec.createdAt - b.rec.createdAt)) visit(e)
        for (const e of order) e.lastResendAt = now
        for (const e of order) {
            if (ctx.signal?.aborted) return
            const o = await this.woc.broadcast(ctx, e.rec.txid, toHex(e.raw))
            if (o.state === "SUBMITTED")
                this.applyState(e, JournalState.Submitted, "", false, o.detail === "txn-already-known", "")
            else if (o.state === "CONFLICT") this.applyState(e, JournalState.Conflict, "", false, false, "")
            this.log.info("woc resend", { kind: e.rec.kind, txid: e.rec.txid, result: o.state })
        }
    }

    /** ジャーナルの圧縮。終端でない記録と、保持期間内の終端の記録を残す */
    compact(): void {
        this.lastCompact = this.now()
        this.db.setMeta(META_LAST_COMPACT, String(this.lastCompact))
        const all = [...this.led.byTxid.values()].map((e) => e.rec as JournalRecord)
        const keep = retainJournal(all, this.now(), this.timing.retentionMs)
        if (keep.length === all.length) return
        const kept = new Set(keep.map((k) => k.txid))
        const drop = all.filter((r) => !kept.has(r.txid)).map((r) => r.txid)
        this.db.deleteJournal(drop)
        for (const txid of drop) {
            const e = this.led.byTxid.get(txid)
            if (e?.rec.state === JournalState.Mined) this.extConfirmed.set(txid, true)
            this.led.remove(txid)
        }
    }

    // ------------------------------------------------------------------ ファンアウト

    /** アンカーが ANCHOR_POOL_MIN 未満か資金が POOL_MIN_UTXOS 未満なら、裏でファンアウトを始める */
    maybeFanout(): void {
        if (!this.started || this.closed || this.fanoutBusy || !this.loops) return
        const [a, f] = this.poolCounts()
        if (a >= this.cfg.anchorPoolMin && f >= this.cfg.poolMinUtxos) return
        for (const e of this.led.byTxid.values()) {
            const st = e.rec.state
            if (
                e.rec.kind === "fanout" &&
                (st === JournalState.Signed || st === JournalState.Submitted || st === JournalState.Conflict)
            )
                return // 進行中のファンアウトは 1 つだけ
        }
        this.fanoutBusy = true
        this.spawn(async () => {
            try {
                const res = await this.fanout({ deadline: this.now() + 120_000 }, 0, 0)
                this.log.info("fan-out", {
                    txid: res.txid,
                    state: res.state,
                    anchors: res.anchors,
                    funding: res.funding,
                })
            } catch (e) {
                if (!(e instanceof NothingToDoError)) this.log.warn("fan-out failed", { err: shortErr(e) })
            } finally {
                this.fanoutBusy = false
            }
        })
    }

    /**
     * ANCHOR_SATS の出力を anchors 個、FUNDING_UTXO_SATS の出力を funding 個（とお釣り）作るファンアウト Tx を
     * 署名・記録・送信する。0 は「最小値の 2 倍まで補充」。資金が足りなければ数を減らす
     */
    async fanout(ctx: Ctx, anchors0: number, funding0: number): Promise<FanoutResult> {
        let anchors = anchors0
        let funding = funding0
        if (anchors <= 0 && funding <= 0) {
            const [a, f] = this.poolCounts()
            if (a < this.cfg.anchorPoolMin) anchors = 2 * this.cfg.anchorPoolMin - a
            if (f < this.cfg.poolMinUtxos) funding = 2 * this.cfg.poolMinUtxos - f
            if (anchors <= 0 && funding <= 0) throw new NothingToDoError()
        }
        let lastErr: RelayError | null = null
        while (anchors > 0 || funding > 0) {
            const outputs: TxOut[] = []
            for (let i = 0; i < anchors; i++)
                outputs.push({ satoshis: this.cfg.anchorSats, lockingScript: this.key.lockScript.slice() })
            for (let i = 0; i < funding; i++)
                outputs.push({ satoshis: this.cfg.fundingUtxoSats, lockingScript: this.key.lockScript.slice() })
            let e: Entry
            try {
                e = this.fundSignJournal({
                    kind: "fanout",
                    tx: { version: 1, inputs: [], outputs, lockTime: 0 },
                    owned: [],
                    foreign: new Map(),
                    parentDepth: 0,
                    client: "",
                    idemKey: "",
                    clientPartHash: "",
                    resv: null,
                })
            } catch (err) {
                if (!(err instanceof RelayError)) throw err
                lastErr = err
                if (err.code !== ErrorCode.NoFunds) throw err
                if (funding > 0) funding = Math.floor(funding / 2)
                else if (anchors > 0) anchors = Math.floor(anchors / 2)
                continue
            }
            const res = await this.broadcast(ctx, e)
            return { txid: e.rec.txid, state: e.rec.state, anchors, funding, ...(res.unknown ? { unknown: true } : {}) }
        }
        if (lastErr) throw lastErr
        throw new NothingToDoError()
    }
}

export type { MutableRecord }
