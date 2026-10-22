// ARC のクライアント。応答（HTTP ステータス、本文の status、txStatus、competingTxs）を自分で分類する（SPEC §7.2.1 (2)）

import { type Clock, type Ctx, isHex64, withTimeout } from "../util"
import { transportError, truncate, UpstreamError } from "./errors"
import type { Fetcher, Outcome } from "./woc"

export const DEFAULT_ARC_BASE = "https://testnet.arc.gorillapool.io/v1"
const ARC_HTTP_TIMEOUT_MS = 20_000
const ARC_MAX_BODY = 4 * 1024 * 1024
export const ARC_WAIT_FOR = "SEEN_ON_NETWORK"
export const ARC_MAX_TIMEOUT = "15"

export interface ArcOptions {
    readonly baseUrl?: string
    readonly apiKey?: string
    readonly fetch: Fetcher
    readonly now: Clock
}

interface ArcResult {
    readonly status: number
    readonly body: string
}

export class ArcClient {
    readonly base: string
    private readonly apiKey: string
    private readonly fetcher: Fetcher
    private readonly now: Clock

    constructor(o: ArcOptions) {
        this.base = (o.baseUrl ?? DEFAULT_ARC_BASE).replace(/\/+$/, "")
        this.apiKey = o.apiKey ?? ""
        this.fetcher = o.fetch
        this.now = o.now
    }

    private async request(
        ctx: Ctx,
        method: "GET" | "POST",
        path: string,
        body: Uint8Array | null,
        hdr: Record<string, string>,
    ): Promise<ArcResult> {
        const c = withTimeout(ctx, ARC_HTTP_TIMEOUT_MS, this.now)
        const headers = new Headers(hdr)
        if (this.apiKey) headers.set("Authorization", `Bearer ${this.apiKey}`)
        const resp = await this.fetcher(
            new Request(this.base + path, {
                method,
                headers,
                body: body === null ? null : (body.slice().buffer as ArrayBuffer),
                signal: c.signal ?? null,
            }),
        )
        const buf = new Uint8Array(await resp.arrayBuffer())
        return { status: resp.status, body: new TextDecoder().decode(buf.subarray(0, ARC_MAX_BODY)) }
    }

    /** EF の本文を X-WaitFor: SEEN_ON_NETWORK、X-MaxTimeout: 15 で POST /tx に送り、分類する */
    async broadcast(ctx: Ctx, txid: string, ef: Uint8Array): Promise<Outcome> {
        try {
            const r = await this.request(ctx, "POST", "/tx", ef, {
                "Content-Type": "application/octet-stream",
                "X-WaitFor": ARC_WAIT_FOR,
                "X-MaxTimeout": ARC_MAX_TIMEOUT,
            })
            return classifyArc(txid, r.status, r.body, null)
        } catch (e) {
            return classifyArc(txid, 0, "", e)
        }
    }

    /** GET /tx/{txid}。404 は found=false */
    async status(ctx: Ctx, txid: string): Promise<{ outcome: Outcome | null; found: boolean; error?: UpstreamError }> {
        let r: ArcResult
        try {
            r = await this.request(ctx, "GET", `/tx/${txid}`, null, { Accept: "application/json" })
        } catch (e) {
            return { outcome: null, found: false, error: transportError(e) }
        }
        if (r.status === 404) return { outcome: null, found: false }
        const o = classifyArc(txid, r.status, r.body, null)
        if (o.state === "UNKNOWN")
            return { outcome: o, found: false, error: new UpstreamError("status", o.detail, r.status) }
        return { outcome: o, found: true }
    }

    /** GET /policy。200 以外は失敗（起動の条件） */
    async policy(ctx: Ctx): Promise<void> {
        let r: ArcResult
        try {
            r = await this.request(ctx, "GET", "/policy", null, { Accept: "application/json" })
        } catch (e) {
            throw transportError(e)
        }
        if (r.status !== 200) throw new UpstreamError("status", truncate(r.body, 200), r.status)
    }
}

function arcFailStatus(s: number): boolean {
    return s === 400 || (s >= 460 && s <= 465) || (s >= 467 && s <= 469) || s === 473
}

const SEEN = new Set(["SEEN_ON_NETWORK", "ACCEPTED_BY_NETWORK"])

/**
 * SEEN_ON_NETWORK / ACCEPTED_BY_NETWORK → SEEN、MINED → MINED、DOUBLE_SPEND_ATTEMPTED → CONFLICT（competingTxs[0]）、
 * REJECTED か本文 status 400・460–465・467–469・473 → FAILED、その他の txStatus → SUBMITTED、
 * それ以外の HTTP エラー・非 JSON・5xx・タイムアウト・切断 → 結果不明
 */
export function classifyArc(txid: string, httpStatus: number, body: string, error: unknown): Outcome {
    if (error !== null && error !== undefined) return { state: "UNKNOWN", detail: transportError(error).message }
    let j: unknown
    try {
        j = JSON.parse(body)
    } catch {
        return { state: "UNKNOWN", detail: `non-JSON ARC response (HTTP ${httpStatus})` }
    }
    if (j === null) j = {}
    if (typeof j !== "object" || Array.isArray(j))
        return { state: "UNKNOWN", detail: `non-JSON ARC response (HTTP ${httpStatus})` }
    const r = j as Record<string, unknown>
    const s = (k: string): string => (typeof r[k] === "string" ? (r[k] as string) : "")
    const txs = s("txStatus")
    let detail = s("title").trim()
    const d = s("detail")
    if (d !== "") detail = `${detail}: ${d}`.trim()
    const extra = s("extraInfo")
    if (extra !== "") detail = `${detail} ${extra}`.trim()
    const base = {
        txStatus: txs,
        detail: truncate(detail, 300),
        blockHash: s("blockHash").toLowerCase(),
        blockHeight: typeof r.blockHeight === "number" ? r.blockHeight : 0,
    }
    const rtxid = s("txid")
    if (rtxid !== "" && txid !== "" && rtxid.toLowerCase() !== txid.toLowerCase() && txs !== "") {
        return { ...base, state: "UNKNOWN", detail: "ARC answered for a different txid" }
    }
    if (SEEN.has(txs)) return { ...base, state: "SEEN" }
    if (txs === "MINED") return { ...base, state: "MINED" }
    if (txs === "DOUBLE_SPEND_ATTEMPTED") {
        const comp = Array.isArray(r.competingTxs) ? r.competingTxs : []
        const c = comp.find((x): x is string => isHex64(x) && x.toLowerCase() !== txid.toLowerCase())
        return c ? { ...base, state: "CONFLICT", competingTxid: c.toLowerCase() } : { ...base, state: "CONFLICT" }
    }
    let bodyStatus = typeof r.status === "number" ? r.status : 0
    if (bodyStatus === 0) bodyStatus = httpStatus
    if (txs === "REJECTED" || arcFailStatus(bodyStatus)) return { ...base, state: "FAILED" }
    if (httpStatus < 200 || httpStatus >= 300) return { ...base, state: "UNKNOWN" }
    if (txs !== "") return { ...base, state: "SUBMITTED" }
    return { ...base, state: "UNKNOWN" }
}
