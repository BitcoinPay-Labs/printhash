// 読み取りの API（SPEC §7.2.2）。上流への対応づけ、検証、キャッシュの TTL

import { sha256d, toHex } from "@printhash/bsc"
import { JournalState } from "@printhash/db"
import { ErrorCode, RelayError, upstreamTimeout } from "@printhash/error"
import { parseStrict, txidHex } from "../txrules"
import type { Priority } from "../upstream/bucket"
import { isNotFound, isTimeout } from "../upstream/errors"
import type { ChainInfo, HeaderInfo, SpentInfo, TSC, TxInfo } from "../upstream/woc"
import { type Ctx, displayTxid, isHex64, outpointKey, shortErr, withTimeout } from "../util"
import { TtlCache } from "./cache"
import type { Relay } from "./relay"

// SPEC §7.2.2 (8) の TTL
const TTL_SPENT_UNCONFIRMED = 30_000
const TTL_SPENT_CONFIRMED = 600_000
const TTL_STATUS_0 = 15_000
const TTL_STATUS_1_TO_5 = 60_000
const TTL_STATUS_6 = 3_600_000
const TTL_PROOF_DEEP = 3_600_000
const TTL_PROOF_SHALLOW = 60_000
const TTL_NEGATIVE_RAW = 10_000
const TTL_HEADER_TIP = 15_000
const TTL_HEIGHT_SHALLOW = 60_000
const TTL_HEIGHT_DEEP = 3_600_000
const TTL_CHAIN_TIP = 5_000
const READ_TIMEOUT_MS = 30_000

export interface SpentResponse {
    readonly spent: boolean
    readonly txid?: string
    readonly vin?: number
    readonly status?: "confirmed" | "unconfirmed"
}

export interface StatusResponse {
    readonly confirmations: number
    readonly blockHeight?: number
    readonly blockHash?: string
}

export interface HeaderResponse {
    readonly hash: string
    readonly height: number
    readonly raw: string
    readonly nextblockhash: string | null
}

export interface TipResponse {
    readonly height: number
    readonly hash: string
}

/** キャッシュ外の読み取りのたびに 1 回呼ぶ。false なら RATE_LIMITED にする（null は枠なし） */
export type ReadQuota = (() => boolean) | null

/** 上流の失敗を API のエラーにする: NOT_FOUND、UPSTREAM 504（タイムアウト）、UPSTREAM 502 */
export function upstreamErr(e: unknown): RelayError {
    if (e instanceof RelayError) return e
    if (isNotFound(e)) return new RelayError(ErrorCode.NotFound, "not found")
    if (isTimeout(e)) return upstreamTimeout("upstream timeout")
    return new RelayError(ErrorCode.Upstream, `upstream error: ${shortErr(e)}`)
}

function statusTtl(conf: number): number {
    if (conf <= 0) return TTL_STATUS_0
    if (conf <= 5) return TTL_STATUS_1_TO_5
    return TTL_STATUS_6
}

function revHex32(s: string): Uint8Array {
    if (!isHex64(s)) throw new Error("not a 32-byte hash")
    const b = new Uint8Array(32)
    for (let i = 0; i < 32; i++) b[31 - i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
    return b
}

function putU32(out: Uint8Array, off: number, v: number): void {
    out[off] = v & 0xff
    out[off + 1] = (v >>> 8) & 0xff
    out[off + 2] = (v >>> 16) & 0xff
    out[off + 3] = (v >>> 24) & 0xff
}

/**
 * WoC の JSON から 80 バイトのヘッダーを組み直す。LE u32 version、prev と merkle root（表示 hex の逆順）、
 * LE u32 time、parseInt(bits,16) の LE u32、LE u32 nonce
 */
export function buildHeader(h: HeaderInfo): Uint8Array {
    const out = new Uint8Array(80)
    if (!Number.isInteger(h.version) || h.version < -(2 ** 31) || h.version > 0xffffffff)
        throw new Error("version out of range")
    putU32(out, 0, h.version >>> 0)
    if (h.previousblockhash !== "") out.set(revHex32(h.previousblockhash), 4)
    out.set(revHex32(h.merkleroot), 36)
    if (!Number.isInteger(h.time) || h.time < 0 || h.time > 0xffffffff) throw new Error("time/nonce out of range")
    if (!Number.isInteger(h.nonce) || h.nonce < 0 || h.nonce > 0xffffffff) throw new Error("time/nonce out of range")
    putU32(out, 68, h.time)
    if (!/^[0-9a-fA-F]{1,8}$/.test(h.bits)) throw new Error("bits: invalid")
    putU32(out, 72, Number.parseInt(h.bits, 16))
    putU32(out, 76, h.nonce)
    return out
}

function validateTsc(t: TSC, txid: string): string | null {
    if (!isHex64(t.txOrId) || t.txOrId.toLowerCase() !== txid.toLowerCase()) return "proof txOrId does not match"
    if (!isHex64(t.target)) return "proof target is not a block hash"
    if (t.nodes.length > 64) return "proof too deep"
    for (let i = 0; i < t.nodes.length; i++) {
        const n = t.nodes[i]!
        if (n === "*") {
            if (Math.floor(t.index / 2 ** i) % 2 !== 0) return "proof uses '*' on a right-hand node"
            continue
        }
        if (!isHex64(n)) return `proof node ${i} is not a hash`
    }
    return null
}

export class Reader {
    private readonly r: Relay
    private readonly rawNeg: TtlCache<true>
    private readonly spentC: TtlCache<SpentResponse>
    private readonly statusC: TtlCache<StatusResponse>
    private readonly proofC: TtlCache<TSC>
    private readonly headerHash: TtlCache<HeaderResponse>
    private readonly headerHeight: TtlCache<HeaderResponse>
    private readonly tipC: TtlCache<TipResponse>

    constructor(r: Relay) {
        this.r = r
        const now = r.now
        this.rawNeg = new TtlCache(10_000, now)
        this.spentC = new TtlCache(20_000, now)
        this.statusC = new TtlCache(20_000, now)
        this.proofC = new TtlCache(20_000, now)
        this.headerHash = new TtlCache(50_000, now)
        this.headerHeight = new TtlCache(50_000, now)
        this.tipC = new TtlCache(1, now)
    }

    /** 公開の読み取りの枠を取り、上流の呼び出しに期限を付ける */
    private upstreamCtx(ctx: Ctx, quota: ReadQuota): Ctx {
        if (quota !== null && !quota()) {
            throw new RelayError(ErrorCode.RateLimited, "too many uncached reads from this client; try again later")
        }
        return withTimeout(ctx, READ_TIMEOUT_MS, this.r.now)
    }

    /** 生 Tx: 自前の台帳 → 検証済みキャッシュ → WoC（ハッシュを検証してから無期限でキャッシュ、404 は 10 秒の否定キャッシュ） */
    async rawTx(ctx: Ctx, txid: string, prio: Priority, quota: ReadQuota): Promise<Uint8Array> {
        const e = this.r.led.served(txid)
        if (e) return e.raw
        const cached = this.r.db.getRawCache(txid)
        if (cached !== null) return cached
        if (this.rawNeg.get(txid)) throw new RelayError(ErrorCode.NotFound, "transaction not found")
        const c = this.upstreamCtx(ctx, quota)
        let raw: Uint8Array
        try {
            raw = await this.r.woc.rawTx(c, prio, txid)
        } catch (err) {
            if (isNotFound(err)) {
                this.rawNeg.set(txid, true, TTL_NEGATIVE_RAW)
                throw new RelayError(ErrorCode.NotFound, "transaction not found")
            }
            throw upstreamErr(err)
        }
        if (txidHex(raw) !== txid)
            throw new RelayError(ErrorCode.Upstream, "upstream transaction does not hash to the requested txid")
        try {
            this.r.db.putRawCache(txid, raw)
        } catch (err) {
            this.r.log.warn("raw cache write failed", { err: shortErr(err) })
        }
        return raw
    }

    /** GET /v1/tx/{txid}/hex */
    async txHex(ctx: Ctx, txid: string, quota: ReadQuota): Promise<string> {
        return toHex(await this.rawTx(ctx, txid, "read", quota))
    }

    private ledgerSpent(key: string): SpentResponse | null {
        const s = this.r.led.spentBy.get(key)
        if (!s) return null
        const e = this.r.led.byTxid.get(s.txid)
        if (e && e.rec.state !== JournalState.Failed)
            return { spent: true, txid: s.txid, vin: s.vin, status: "unconfirmed" }
        return null
    }

    private ledgerHasOutput(txid: string, vout: number): boolean {
        const e = this.r.led.served(txid)
        if (!e) return false
        try {
            return vout < parseStrict(e.raw).outputs.length
        } catch {
            return false
        }
    }

    /** GET /v1/tx/{txid}/out/{vout}/spent。spent:false はキャッシュしない */
    async spent(ctx: Ctx, txid: string, vout: number, quota: ReadQuota): Promise<SpentResponse> {
        const key = outpointKey(txid, vout)
        const hit = this.spentC.get(key)
        if (hit) return hit
        const c = this.upstreamCtx(ctx, quota)
        let info: SpentInfo | null
        try {
            info = await this.r.woc.spent(c, "read", txid, vout)
        } catch (err) {
            const la = this.ledgerSpent(key)
            if (la) return la
            if (isNotFound(err)) {
                // WoC は ARC が受理した直後の Tx をまだ索引しておらず 400 を返すことがある。自分が送った親なら出力は
                // 存在し、台帳に使用 Tx もないので未使用と答える
                if (this.ledgerHasOutput(txid, vout)) return { spent: false }
                throw new RelayError(ErrorCode.NotFound, "output not found")
            }
            throw upstreamErr(err)
        }
        if (info === null) return this.ledgerSpent(key) ?? { spent: false }
        const s = this.r.led.spentBy.get(key)
        if (s && s.txid !== info.txid) {
            // MINED の台帳の Tx は WoC の言葉だけでは FAILED にしない（再編成でしか置き換わらない）
            const e = this.r.led.byTxid.get(s.txid)
            if (e && e.rec.state !== JournalState.Mined)
                this.r.failEntry(e, `WhatsOnChain reports a different spender ${info.txid}`)
        }
        const resp: SpentResponse = { spent: true, txid: info.txid, vin: info.vin, status: info.status }
        this.spentC.set(key, resp, info.status === "confirmed" ? TTL_SPENT_CONFIRMED : TTL_SPENT_UNCONFIRMED)
        return resp
    }

    /** GET /v1/tx/{txid}/status */
    async txStatus(ctx: Ctx, txid: string, quota: ReadQuota): Promise<StatusResponse> {
        const hit = this.statusC.get(txid)
        if (hit) return hit
        const c = this.upstreamCtx(ctx, quota)
        let info: TxInfo
        try {
            info = await this.r.woc.txStatus(c, "read", txid)
        } catch (err) {
            if (isNotFound(err)) {
                if (this.r.led.served(txid)) return { confirmations: 0 }
                throw new RelayError(ErrorCode.NotFound, "transaction not found")
            }
            throw upstreamErr(err)
        }
        const resp: StatusResponse =
            info.blockHash !== "" && info.confirmations > 0
                ? { confirmations: info.confirmations, blockHeight: info.blockHeight, blockHash: info.blockHash }
                : { confirmations: info.confirmations }
        this.statusC.set(txid, resp, statusTtl(resp.confirmations))
        return resp
    }

    /** GET /v1/tx/{txid}/proof。状態の照会で得たブロックハッシュと target が一致する要素を選ぶ（なければ先頭） */
    async proof(ctx: Ctx, txid: string, quota: ReadQuota): Promise<TSC> {
        const hit = this.proofC.get(txid)
        if (hit) return hit
        let blockHash = ""
        let conf = 0
        try {
            const st = await this.txStatus(ctx, txid, quota)
            blockHash = st.blockHash ?? ""
            conf = st.confirmations
        } catch (err) {
            if (err instanceof RelayError && err.code === ErrorCode.RateLimited) throw err
        }
        const c = this.upstreamCtx(ctx, quota)
        let arr: TSC[]
        try {
            arr = await this.r.woc.proofTSC(c, "read", txid)
        } catch (err) {
            throw upstreamErr(err)
        }
        let pick = arr[0]!
        if (blockHash !== "") pick = arr.find((p) => p.target.toLowerCase() === blockHash) ?? pick
        const bad = validateTsc(pick, txid)
        if (bad !== null) throw new RelayError(ErrorCode.Upstream, `upstream proof invalid: ${bad}`)
        const out: TSC = {
            index: pick.index,
            txOrId: pick.txOrId.toLowerCase(),
            target: pick.target.toLowerCase(),
            nodes: pick.nodes.map((n) => n.toLowerCase()),
        }
        this.proofC.set(txid, out, conf >= 6 ? TTL_PROOF_DEEP : TTL_PROOF_SHALLOW)
        return out
    }

    private verifiedHeader(info: HeaderInfo, wantHash: string): HeaderResponse {
        let raw: Uint8Array
        try {
            raw = buildHeader(info)
        } catch (err) {
            throw new RelayError(ErrorCode.Upstream, `upstream header invalid: ${shortErr(err)}`)
        }
        const got = displayTxid(sha256d(raw))
        if (got !== info.hash.toLowerCase() || (wantHash !== "" && got !== wantHash)) {
            throw new RelayError(ErrorCode.Upstream, "upstream header does not hash to the block hash")
        }
        let next: string | null = null
        if (info.nextblockhash !== "") {
            if (!isHex64(info.nextblockhash)) throw new RelayError(ErrorCode.Upstream, "upstream nextblockhash invalid")
            next = info.nextblockhash.toLowerCase()
        }
        return { hash: got, height: info.height, raw: toHex(raw), nextblockhash: next }
    }

    /** GET /v1/header/{hash} */
    async headerByHash(ctx: Ctx, hash: string, quota: ReadQuota): Promise<HeaderResponse> {
        const hit = this.headerHash.get(hash)
        if (hit) return hit
        const c = this.upstreamCtx(ctx, quota)
        let info: HeaderInfo
        try {
            info = await this.r.woc.header(c, "read", hash)
        } catch (err) {
            throw upstreamErr(err)
        }
        const resp = this.verifiedHeader(info, hash)
        this.headerHash.set(hash, resp, resp.nextblockhash === null ? TTL_HEADER_TIP : 0)
        return resp
    }

    /** GET /v1/header/height/{h} */
    async headerByHeight(ctx: Ctx, height: number, quota: ReadQuota): Promise<HeaderResponse> {
        const key = String(height)
        const hit = this.headerHeight.get(key)
        if (hit) return hit
        const c = this.upstreamCtx(ctx, quota)
        let info: HeaderInfo
        try {
            info = await this.r.woc.header(c, "read", key)
        } catch (err) {
            throw upstreamErr(err)
        }
        if (info.height < 0 || info.height !== height)
            throw new RelayError(ErrorCode.Upstream, "upstream header height mismatch")
        const resp = this.verifiedHeader(info, "")
        let ttl = TTL_HEIGHT_SHALLOW
        if (resp.nextblockhash === null) ttl = TTL_HEADER_TIP
        else if (info.confirmations >= 6) ttl = TTL_HEIGHT_DEEP
        this.headerHeight.set(key, resp, ttl)
        return resp
    }

    /** GET /v1/chain/tip */
    async chainTip(ctx: Ctx, quota: ReadQuota): Promise<TipResponse> {
        const hit = this.tipC.get("tip")
        if (hit) return hit
        const c = this.upstreamCtx(ctx, quota)
        let info: ChainInfo
        try {
            info = await this.r.woc.chainInfo(c, "read")
        } catch (err) {
            throw upstreamErr(err)
        }
        const resp: TipResponse = { height: info.blocks, hash: info.bestBlockHash }
        this.tipC.set("tip", resp, TTL_CHAIN_TIP)
        return resp
    }
}
