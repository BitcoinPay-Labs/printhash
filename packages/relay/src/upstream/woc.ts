// WhatsOnChain のクライアント。プロセス全体のトークンバケット、同一要求の合流、429 の指数バックオフ、
// ブロードキャスト結果の分類（SPEC §7.2.1 (3)、§7.2.2）

import { type Clock, type Ctx, isHex64, sleep } from "../util"
import { type Priority, type Sleeper, TokenBucket } from "./bucket"
import { NotFoundError, transportError, truncate, UpstreamError } from "./errors"

export const DEFAULT_WOC_BASE = "https://api.whatsonchain.com/v1/bsv/test"
/** SPEC §7.2.2 の 429 の予定（0.5/1/2 秒、最大 3 回） */
export const DEFAULT_BACKOFF_MS: readonly number[] = [500, 1000, 2000]
/** 合流した GET の上限（バケットの待ち + 試行 + バックオフ）。リレーの読み取りの期限と同じ */
export const WOC_DETACHED_LIMIT_MS = 30_000
const WOC_MAX_BODY = 64 * 1024 * 1024

export type Fetcher = (req: Request) => Promise<Response>

export interface RawResponse {
    readonly status: number
    readonly body: Uint8Array
}

export interface WocOptions {
    readonly baseUrl?: string
    readonly apiKey?: string
    readonly rps?: number
    readonly fetch: Fetcher
    readonly now: Clock
    readonly backoffMs?: readonly number[]
    readonly sleep?: Sleeper
}

interface Call {
    readonly done: Promise<void>
    readonly deadline: number
    waiters: number
    finished: boolean
    readonly controller: AbortController
    res?: RawResponse
    err?: unknown
    expired: boolean
}

export interface SpentInfo {
    readonly txid: string
    readonly vin: number
    readonly status: "confirmed" | "unconfirmed"
}

export interface TxInfo {
    readonly txid: string
    readonly confirmations: number
    readonly blockHash: string
    readonly blockHeight: number
}

export interface TSC {
    index: number
    txOrId: string
    target: string
    nodes: string[]
}

export interface HeaderInfo {
    readonly hash: string
    readonly confirmations: number
    readonly height: number
    readonly version: number
    readonly merkleroot: string
    readonly time: number
    readonly nonce: number
    readonly bits: string
    readonly previousblockhash: string
    readonly nextblockhash: string
}

export interface ChainInfo {
    readonly blocks: number
    readonly bestBlockHash: string
}

export interface UnspentItem {
    readonly height: number
    readonly txPos: number
    readonly txHash: string
    readonly value: number
    readonly isSpentInMempoolTx: boolean
}

export type BroadcastState = "SEEN" | "MINED" | "SUBMITTED" | "CONFLICT" | "FAILED" | "UNKNOWN"

export interface Outcome {
    readonly state: BroadcastState
    readonly competingTxid?: string
    readonly txStatus?: string
    readonly detail: string
    readonly blockHash?: string
    readonly blockHeight?: number
}

const decoder = new TextDecoder()

export function bodyText(r: RawResponse): string {
    return decoder.decode(r.body)
}

function statusErr(r: RawResponse): UpstreamError {
    return new UpstreamError("status", truncate(bodyText(r), 200), r.status)
}

function parseJson(r: RawResponse): unknown {
    try {
        return JSON.parse(bodyText(r))
    } catch {
        return undefined
    }
}

function abortPromise(signal: AbortSignal | undefined): Promise<never> | null {
    if (!signal) return null
    return new Promise((_, reject) => {
        if (signal.aborted) reject(signal.reason)
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    })
}

function num(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null
}

function str(v: unknown): string {
    return typeof v === "string" ? v : ""
}

export class WocClient {
    readonly base: string
    private readonly apiKey: string
    private readonly fetcher: Fetcher
    readonly bucket: TokenBucket
    private readonly backoff: readonly number[]
    private readonly sleeper: Sleeper
    private readonly now: Clock
    private readonly calls = new Map<string, Call>()

    constructor(o: WocOptions) {
        this.base = (o.baseUrl ?? DEFAULT_WOC_BASE).replace(/\/+$/, "")
        this.apiKey = o.apiKey ?? ""
        this.fetcher = o.fetch
        this.now = o.now
        this.sleeper = o.sleep ?? sleep
        this.bucket = new TokenBucket(o.rps && o.rps > 0 ? o.rps : 3, o.now, this.sleeper)
        this.backoff = o.backoffMs ?? DEFAULT_BACKOFF_MS
    }

    /** バケットを通して 1 回の要求を送る。429 は予定どおり待って再送する */
    async do(ctx: Ctx, prio: Priority, method: "GET" | "POST", path: string, body?: Uint8Array): Promise<RawResponse> {
        for (let attempt = 0; ; attempt++) {
            try {
                await this.bucket.wait(ctx, prio)
            } catch (e) {
                throw transportError(e)
            }
            const headers = new Headers({ Accept: "application/json" })
            if (body !== undefined) headers.set("Content-Type", "application/json")
            if (this.apiKey) headers.set("Authorization", this.apiKey)
            let resp: Response
            let bytes: Uint8Array
            try {
                resp = await this.fetcher(
                    new Request(this.base + path, {
                        method,
                        headers,
                        body: body === undefined ? null : (body.slice().buffer as ArrayBuffer),
                        signal: ctx.signal ?? null,
                    }),
                )
                bytes = new Uint8Array(await resp.arrayBuffer())
            } catch (e) {
                throw transportError(e)
            }
            if (bytes.length > WOC_MAX_BODY) throw new UpstreamError("decode", "response body too large")
            if (resp.status === 429) {
                const wait = this.backoff[attempt]
                if (wait !== undefined) {
                    try {
                        await this.sleeper(wait, ctx.signal)
                    } catch (e) {
                        throw transportError(e)
                    }
                    continue
                }
                throw new UpstreamError("rate_limited", "", 429)
            }
            return { status: resp.status, body: bytes }
        }
    }

    /**
     * 合流する GET。同じパス・同じ優先度の同時要求は 1 回の上流呼び出しを共有する。共有の呼び出しは最初の
     * 呼び出し側の期限（最大 30 秒）で走り、待つ者がいなくなった時点で取り消す
     */
    async get(ctx: Ctx, prio: Priority, path: string): Promise<RawResponse> {
        let limit = this.now() + WOC_DETACHED_LIMIT_MS
        if (ctx.deadline !== undefined && ctx.deadline < limit) limit = ctx.deadline
        const key = `${prio} ${path}`
        for (;;) {
            if (ctx.signal?.aborted) throw transportError(ctx.signal.reason)
            const c = this.join(key, path, prio, limit)
            const ab = abortPromise(ctx.signal)
            try {
                await (ab ? Promise.race([c.done, ab]) : c.done)
            } catch (e) {
                this.leave(key, c)
                throw transportError(e)
            }
            this.leave(key, c)
            if (c.err !== undefined && c.expired && c.deadline < limit) continue
            if (c.err !== undefined) throw c.err
            return c.res as RawResponse
        }
    }

    private join(key: string, path: string, prio: Priority, limit: number): Call {
        const existing = this.calls.get(key)
        if (existing) {
            existing.waiters++
            return existing
        }
        const controller = new AbortController()
        const timer = setTimeout(
            () => controller.abort(new DOMException("deadline", "TimeoutError")),
            Math.max(0, limit - this.now()),
        )
        let resolve!: () => void
        const done = new Promise<void>((r) => {
            resolve = r
        })
        const c: Call = { done, deadline: limit, waiters: 1, finished: false, controller, expired: false }
        this.calls.set(key, c)
        void (async () => {
            try {
                c.res = await this.do({ signal: controller.signal, deadline: limit }, prio, "GET", path)
            } catch (e) {
                c.err = e
            }
            c.expired = controller.signal.aborted
            clearTimeout(timer)
            if (this.calls.get(key) === c) this.calls.delete(key)
            c.finished = true
            resolve()
        })()
        return c
    }

    private leave(key: string, c: Call): void {
        c.waiters--
        if (c.waiters > 0 || c.finished) return
        if (this.calls.get(key) === c) this.calls.delete(key)
        c.controller.abort(new DOMException("abandoned", "AbortError"))
    }

    /** テスト用: 進行中の合流呼び出しの数 */
    get inflight(): number {
        return this.calls.size
    }

    /** GET /tx/{txid}/hex。404 → NotFoundError。ハッシュの検査は呼び出し側 */
    async rawTx(ctx: Ctx, prio: Priority, txid: string): Promise<Uint8Array> {
        const r = await this.get(ctx, prio, `/tx/${txid}/hex`)
        if (r.status === 200) {
            const s = bodyText(r)
                .trim()
                .replace(/^"+|"+$/g, "")
            if (s.length === 0 || s.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(s))
                throw new UpstreamError("decode", "transaction hex is not valid hex")
            const out = new Uint8Array(s.length / 2)
            for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16)
            return out
        }
        if (r.status === 404) throw new NotFoundError()
        throw statusErr(r)
    }

    /** GET /tx/{txid}/{vout}/spent。404 → null（未使用）、400 → NotFoundError */
    async spent(ctx: Ctx, prio: Priority, txid: string, vout: number): Promise<SpentInfo | null> {
        const r = await this.get(ctx, prio, `/tx/${txid}/${vout}/spent`)
        if (r.status === 200) {
            const j = parseJson(r) as Record<string, unknown> | undefined
            const t = j && typeof j === "object" ? j.txid : undefined
            const vin = j && typeof j === "object" ? (j.vin === undefined ? 0 : num(j.vin)) : null
            if (!isHex64(t) || vin === null || vin < 0 || !Number.isInteger(vin))
                throw new UpstreamError("decode", "invalid spent response")
            return { txid: t.toLowerCase(), vin, status: j?.status === "confirmed" ? "confirmed" : "unconfirmed" }
        }
        if (r.status === 404) return null
        if (r.status === 400) throw new NotFoundError()
        throw statusErr(r)
    }

    /** GET /tx/hash/{txid}。404 → NotFoundError。confirmations がなければ 0 */
    async txStatus(ctx: Ctx, prio: Priority, txid: string): Promise<TxInfo> {
        const r = await this.get(ctx, prio, `/tx/hash/${txid}`)
        if (r.status === 200) {
            const j = parseJson(r)
            if (j === null || typeof j !== "object" || Array.isArray(j))
                throw new UpstreamError("decode", "invalid tx status response")
            const o = j as Record<string, unknown>
            const conf = Math.max(0, num(o.confirmations) ?? 0)
            const bh = str(o.blockhash)
            if (bh !== "" && !isHex64(bh)) throw new UpstreamError("decode", "invalid block hash")
            return {
                txid: str(o.txid),
                confirmations: conf,
                blockHash: bh.toLowerCase(),
                blockHeight: num(o.blockheight) ?? 0,
            }
        }
        if (r.status === 404) throw new NotFoundError()
        throw statusErr(r)
    }

    /** GET /tx/{txid}/proof/tsc。404 か null → NotFoundError */
    async proofTSC(ctx: Ctx, prio: Priority, txid: string): Promise<TSC[]> {
        const r = await this.get(ctx, prio, `/tx/${txid}/proof/tsc`)
        if (r.status === 200) {
            const t = bodyText(r).trim()
            if (t === "" || t === "null") throw new NotFoundError()
            const j = parseJson(r)
            const arr = Array.isArray(j) ? j : j && typeof j === "object" ? [j] : null
            if (arr === null) throw new UpstreamError("decode", "invalid proof response")
            const out: TSC[] = []
            for (const x of arr) {
                if (x === null || typeof x !== "object") throw new UpstreamError("decode", "invalid proof response")
                const o = x as Record<string, unknown>
                const index = num(o.index)
                if (index === null || !Number.isInteger(index) || index < 0 || !Array.isArray(o.nodes))
                    throw new UpstreamError("decode", "invalid proof response")
                out.push({ index, txOrId: str(o.txOrId), target: str(o.target), nodes: o.nodes.map((n) => str(n)) })
            }
            if (out.length === 0) throw new NotFoundError()
            return out
        }
        if (r.status === 404) throw new NotFoundError()
        throw statusErr(r)
    }

    /** GET /block/{hash|height}/header。404・400 → NotFoundError */
    async header(ctx: Ctx, prio: Priority, hashOrHeight: string): Promise<HeaderInfo> {
        const r = await this.get(ctx, prio, `/block/${hashOrHeight}/header`)
        if (r.status === 200) {
            const j = parseJson(r)
            if (j === null || typeof j !== "object" || Array.isArray(j))
                throw new UpstreamError("decode", "invalid header response")
            const o = j as Record<string, unknown>
            return {
                hash: str(o.hash),
                confirmations: num(o.confirmations) ?? 0,
                height: num(o.height) ?? 0,
                version: num(o.version) ?? 0,
                merkleroot: str(o.merkleroot),
                time: num(o.time) ?? 0,
                nonce: num(o.nonce) ?? 0,
                bits: str(o.bits),
                previousblockhash: str(o.previousblockhash),
                nextblockhash: str(o.nextblockhash),
            }
        }
        if (r.status === 404 || r.status === 400) throw new NotFoundError()
        throw statusErr(r)
    }

    /** GET /chain/info */
    async chainInfo(ctx: Ctx, prio: Priority): Promise<ChainInfo> {
        const r = await this.get(ctx, prio, "/chain/info")
        if (r.status !== 200) throw statusErr(r)
        const j = parseJson(r) as Record<string, unknown> | undefined
        const blocks = j && typeof j === "object" ? num(j.blocks) : null
        const best = j && typeof j === "object" ? j.bestblockhash : undefined
        if (blocks === null || blocks < 0 || !isHex64(best)) throw new UpstreamError("decode", "invalid chain info")
        return { blocks, bestBlockHash: best.toLowerCase() }
    }

    /** GET /address/{addr}/unspent/all */
    async unspent(ctx: Ctx, prio: Priority, addr: string): Promise<UnspentItem[]> {
        const r = await this.get(ctx, prio, `/address/${addr}/unspent/all`)
        if (r.status === 404) return []
        if (r.status !== 200) throw statusErr(r)
        const j = parseJson(r)
        let items: unknown
        if (Array.isArray(j)) items = j
        else if (j && typeof j === "object") {
            const o = j as Record<string, unknown>
            if (typeof o.error === "string" && o.error !== "")
                throw new UpstreamError("decode", `unspent query error: ${o.error}`)
            items = o.result ?? []
        } else throw new UpstreamError("decode", "invalid unspent response")
        if (!Array.isArray(items)) throw new UpstreamError("decode", "invalid unspent response")
        return items.map((x) => {
            const o = (x ?? {}) as Record<string, unknown>
            const txHash = o.tx_hash
            const txPos = num(o.tx_pos)
            const value = num(o.value)
            if (!isHex64(txHash)) throw new UpstreamError("decode", "invalid unspent tx hash")
            if (txPos === null || value === null) throw new UpstreamError("decode", "invalid unspent response")
            return {
                height: num(o.height) ?? 0,
                txPos,
                txHash: txHash.toLowerCase(),
                value,
                isSpentInMempoolTx: o.isSpentInMempoolTx === true,
            }
        })
    }

    /** POST /tx/raw {"txhex": hex} を送り、結果を分類する */
    async broadcast(ctx: Ctx, txid: string, rawHex: string): Promise<Outcome> {
        const body = new TextEncoder().encode(JSON.stringify({ txhex: rawHex }))
        try {
            const r = await this.do(ctx, "internal", "POST", "/tx/raw", body)
            return classifyWocBroadcast(txid, r.status, bodyText(r), null)
        } catch (e) {
            return classifyWocBroadcast(txid, 0, "", e)
        }
    }
}

/**
 * txid の返却か txn-already-known → SUBMITTED、mempool-conflict / double-spend / inputs-spent → CONFLICT、
 * それ以外 → 結果不明
 */
export function classifyWocBroadcast(txid: string, status: number, body: string, error: unknown): Outcome {
    if (error !== null && error !== undefined) {
        return { state: "UNKNOWN", detail: error instanceof Error ? error.message : String(error) }
    }
    if (status === 200) {
        const t = body.trim().replace(/^"+|"+$/g, "")
        if (isHex64(t) && t.toLowerCase() === txid.toLowerCase()) return { state: "SUBMITTED", detail: "" }
    }
    const lower = body.toLowerCase()
    if (lower.includes("txn-already-known")) return { state: "SUBMITTED", detail: "txn-already-known" }
    if (
        lower.includes("txn-mempool-conflict") ||
        lower.includes("txn-double-spend-detected") ||
        lower.includes("bad-txns-inputs-spent")
    ) {
        return { state: "CONFLICT", detail: truncate(body, 200) }
    }
    return { state: "UNKNOWN", detail: `HTTP ${status}: ${truncate(body, 200)}` }
}
