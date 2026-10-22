// SPEC §7.1 relay client, §7.5 WhatsOnChain read fallback, §7.3 step 3 WoC
// header cross-check, and the §7.1 resend rules.
//
// Everything that comes back from the network is verified before it is
// returned: raw transactions must hash to the requested txid, headers must hash
// to the requested block hash, JSON shapes are checked strictly. `fetch` is
// injectable; every request is bounded by a 20 s timeout (body included).

import { fromHex, reverseBytes, toHex, txidHexToInternal } from "./codec/bytes"
import { outpointFromTxidHex } from "./codec/geometry"
import { err, ok, type Result } from "./codec/result"
import { sha256d } from "./crypto/hash"
import type { Outpoint } from "./model"
import { type BesignNetwork, blockHashHex, serializeBlockHeader } from "./spv/header"
import type { CrossCheckHeader, SpvHeader } from "./spv/inclusion"
import { parseTscProof, type TscProof } from "./spv/merkle"
import {
    type SubmitVerifyErrorCode,
    type VerifiedSubmission,
    verifyContractSubmission,
    verifyResponseSubmission,
} from "./tx"

// ---------------------------------------------------------------------------
// Constants

/** SPEC §6 / §8.3: every network step is cut off after 20 s. */
export const NETWORK_TIMEOUT_MS = 20_000
/** WhatsOnChain testnet API base (SPEC §7.3, §7.5). */
export const WOC_TESTNET_BASE_URL = "https://api.whatsonchain.com/v1/bsv/test"
/** §7.5: serial, ≤ 2 requests per second. */
export const WOC_MIN_INTERVAL_MS = 500
/** §7.5: TypeError (and 429) ⇒ exponential backoff 1/2/4/8 s. */
export const WOC_BACKOFF_MS: ReadonlyArray<number> = Object.freeze([1000, 2000, 4000, 8000])

// ---------------------------------------------------------------------------
// Errors

/** Error codes defined by the relay API (SPEC §7.1). */
export type RelayErrorCode =
    | "BAD_SHAPE"
    | "TOO_LARGE"
    | "SCRIPT_FAILED"
    | "NOT_FOUND"
    | "CONFLICT"
    | "RESERVATION_INVALID"
    | "RATE_LIMITED"
    | "NO_FUNDS"
    | "BROADCAST_FAILED"
    | "UPSTREAM"

export const RELAY_ERROR_CODES: ReadonlyArray<RelayErrorCode> = Object.freeze([
    "BAD_SHAPE",
    "TOO_LARGE",
    "SCRIPT_FAILED",
    "NOT_FOUND",
    "CONFLICT",
    "RESERVATION_INVALID",
    "RATE_LIMITED",
    "NO_FUNDS",
    "BROADCAST_FAILED",
    "UPSTREAM",
])

/**
 * Client-side error codes: the relay codes plus
 * - NETWORK: fetch rejected (TypeError: offline, DNS, CORS, connection reset),
 * - TIMEOUT: no complete answer within the timeout,
 * - SERVER_ERROR: HTTP 5xx without a recognisable relay error body,
 * - HTTP_ERROR: any other unexpected HTTP status,
 * - BAD_RESPONSE: 2xx with an invalid body or failed verification (txid/hash mismatch…).
 */
export type ChainErrorCode = RelayErrorCode | "NETWORK" | "TIMEOUT" | "SERVER_ERROR" | "HTTP_ERROR" | "BAD_RESPONSE"

export type ChainSource = "relay" | "woc"

export interface ChainError {
    readonly code: ChainErrorCode
    readonly message: string
    readonly source: ChainSource
    readonly httpStatus?: number
    /** CONFLICT only (display-order txid). */
    readonly spendingTxid?: string
    /** For BAD_RESPONSE after a POST: the §7.1 verification failure code. */
    readonly detail?: SubmitVerifyErrorCode
}

export type ChainResult<T> = Result<T, ChainError>

/**
 * SPEC §6 mapping of a failed read: 404 NOT_FOUND → 'NOT_FOUND'; network
 * errors, timeouts, 5xx, UPSTREAM, RATE_LIMITED and unverifiable answers →
 * 'UNAVAILABLE'. (Only the Tx1 fetch distinguishes the two; every other failed
 * read during status determination is UNAVAILABLE.)
 */
export function readErrorStatus(e: ChainError): "NOT_FOUND" | "UNAVAILABLE" {
    return e.code === "NOT_FOUND" ? "NOT_FOUND" : "UNAVAILABLE"
}

function chainErr(
    source: ChainSource,
    code: ChainErrorCode,
    message: string,
    extra: Partial<Pick<ChainError, "httpStatus" | "spendingTxid" | "detail">> = {},
): { readonly ok: false; readonly error: ChainError } {
    return err({ code, message, source, ...extra })
}

// ---------------------------------------------------------------------------
// Fetch abstraction

export interface RequestInitLike {
    method?: string
    headers?: Record<string, string>
    body?: string
    signal?: AbortSignal
}

export interface ResponseLike {
    readonly status: number
    text(): Promise<string>
}

/** Injectable fetch (the global `fetch` satisfies it). */
export type FetchLike = (url: string, init: RequestInitLike) => Promise<ResponseLike>

function defaultFetch(): FetchLike {
    const f = (globalThis as { fetch?: FetchLike }).fetch
    if (typeof f !== "function") throw new Error("global fetch is not available; inject one")
    return (url, init) => f.call(globalThis, url, init)
}

interface HttpOk {
    readonly status: number
    readonly text: string
}

class RequestTimeout extends Error {}
class RequestAbandoned extends Error {}

/** Message of the TIMEOUT error returned when the caller's AbortSignal fired. */
export const ABANDONED_MESSAGE = "request abandoned by the caller"

function abandoned(source: ChainSource): { readonly ok: false; readonly error: ChainError } {
    return chainErr(source, "TIMEOUT", ABANDONED_MESSAGE)
}

/**
 * Per-call read options. `signal`: the caller gave up (e.g. its own time box
 * expired) — the request is cancelled, leaves any queue without taking a rate
 * slot, and the call resolves to a TIMEOUT error ({@link ABANDONED_MESSAGE}).
 */
export interface ReadOptions {
    readonly signal?: AbortSignal
}

async function httpRequest(
    fetchImpl: FetchLike,
    url: string,
    init: RequestInitLike,
    timeoutMs: number,
    source: ChainSource,
    external?: AbortSignal,
): Promise<ChainResult<HttpOk>> {
    if (external?.aborted) return abandoned(source)
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let onExternal: (() => void) | undefined
    // The timeout covers the whole exchange (headers and body) and does not rely
    // on the fetch implementation honouring the abort signal.
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            ctrl.abort()
            reject(new RequestTimeout(`no answer within ${timeoutMs} ms`))
        }, timeoutMs)
        if (external !== undefined) {
            onExternal = () => {
                ctrl.abort()
                reject(new RequestAbandoned(ABANDONED_MESSAGE))
            }
            external.addEventListener("abort", onExternal, { once: true })
        }
    })
    const work = (async (): Promise<HttpOk> => {
        const res = await fetchImpl(url, { ...init, signal: ctrl.signal })
        const text = await res.text()
        return { status: res.status, text }
    })()
    work.catch(() => undefined)
    try {
        return ok(await Promise.race([work, timeout]))
    } catch (e) {
        if (e instanceof RequestAbandoned || external?.aborted) return abandoned(source)
        if (e instanceof RequestTimeout || ctrl.signal.aborted)
            return chainErr(source, "TIMEOUT", `no answer within ${timeoutMs} ms`)
        if (e instanceof TypeError) return chainErr(source, "NETWORK", `network error: ${e.message}`)
        return chainErr(source, "NETWORK", e instanceof Error ? e.message : "request failed")
    } finally {
        clearTimeout(timer)
        if (onExternal !== undefined) external?.removeEventListener("abort", onExternal)
    }
}

/** `sleep(ms)`, cut short when `signal` aborts. Resolves to false when aborted. */
async function sleepUnlessAborted(
    sleep: (ms: number) => Promise<void>,
    ms: number,
    signal: AbortSignal | undefined,
): Promise<boolean> {
    if (signal === undefined) {
        await sleep(ms)
        return true
    }
    if (signal.aborted) return false
    let onAbort: (() => void) | undefined
    const aborted = new Promise<void>((resolve) => {
        onAbort = () => resolve()
        signal.addEventListener("abort", onAbort, { once: true })
    })
    try {
        await Promise.race([sleep(ms), aborted])
    } finally {
        if (onAbort !== undefined) signal.removeEventListener("abort", onAbort)
    }
    return !signal.aborted
}

/** Settles like `p`, or with `onAbort()` as soon as `signal` aborts (whichever comes first). */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal, onAbort: () => T): Promise<T> {
    if (signal.aborted) return Promise.resolve(onAbort())
    let listener: (() => void) | undefined
    const aborted = new Promise<T>((resolve) => {
        listener = () => resolve(onAbort())
        signal.addEventListener("abort", listener, { once: true })
    })
    return Promise.race([p, aborted]).finally(() => {
        if (listener !== undefined) signal.removeEventListener("abort", listener)
    })
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown
    } catch {
        return undefined
    }
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v)
}

const HEX64 = /^[0-9a-fA-F]{64}$/
const HEX64_LOWER = /^[0-9a-f]{64}$/

function isU32(v: unknown): v is number {
    return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff
}

function isNonNegSafeInt(v: unknown): v is number {
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0
}

/** Normalise a path txid/hash: lower-case 64-hex or null (SPEC §7.1 BAD_SHAPE). */
function normHash(v: string): string | null {
    const s = typeof v === "string" ? v.trim().toLowerCase() : ""
    return HEX64_LOWER.test(s) ? s : null
}

/** reverse(H2(raw)) == txid. */
function rawMatchesTxid(raw: Uint8Array, txidHex: string): boolean {
    return toHex(reverseBytes(sha256d(raw))) === txidHex
}

// ---------------------------------------------------------------------------
// Shared result types

export interface RelayHealth {
    readonly network: BesignNetwork
    readonly sponsorAddress: string
    readonly balanceSat: number
    readonly feeSatPerKb: number
    readonly maxPayloadBytes: number
    readonly maxResponsePayloadBytes: number
}

export interface Reservation {
    readonly reservationId: string
    readonly anchor: {
        /** Display-order txid. */
        readonly txid: string
        readonly vout: number
        readonly satoshis: number
        readonly lockingScriptHex: string
    }
    /** The anchor as a META.anchor outpoint (txid internal order). */
    readonly outpoint: Outpoint
    /**
     * UNIX seconds on the RELAY's clock, as returned (data only). Never compare it
     * with the device clock: a device that is minutes fast would see every fresh
     * reservation as expired. Use {@link localExpiresAt}.
     */
    readonly expiresAt: number
    /**
     * UNIX seconds on the DEVICE clock (the client's `now`): the time the reserve
     * request was sent + {@link RESERVATION_TTL_SECONDS}. The relay creates the
     * reservation after receiving the request, so this is never later than the
     * real deadline, whatever the clock skew between device and relay.
     */
    readonly localExpiresAt: number
}

/** SPEC §7.2: reservations live for 600 s from creation on the relay. */
export const RESERVATION_TTL_SECONDS = 600

export type SpentInfo =
    | { readonly spent: false }
    | {
          readonly spent: true
          /** Display-order txid of the spending transaction. */
          readonly txid: string
          readonly vin: number
          readonly status: "confirmed" | "unconfirmed"
      }

export interface TxStatusInfo {
    readonly confirmations: number
    readonly blockHeight: number | null
    readonly blockHash: string | null
}

export interface ChainTip {
    readonly height: number
    readonly hash: string
}

/** A verified block header (raw hashes to `hash`). */
export type HeaderInfo = SpvHeader

/**
 * Read access used by status determination (SPEC §6) and inclusion checks
 * (§7.3). Implementations must verify what they return (txid / hash equality).
 */
export interface ChainReader {
    /** Raw transaction whose reverse(H2(raw)) equals `txid`. */
    getTx(txid: string): Promise<ChainResult<Uint8Array>>
    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>>
    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>>
    /** One TSC proof; `blockHashHint` selects among several (WoC). */
    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>>
    /** Header whose reverse(H2(raw)) equals `hash`. */
    getHeader(hash: string): Promise<ChainResult<HeaderInfo>>
}

/**
 * A {@link ChainReader} whose reads also accept {@link ReadOptions} (an abort
 * signal). Every ChainReader is structurally assignable to it (extra options are
 * ignored by readers that do not support them); {@link WocClient} honours them.
 */
export interface AbortableChainReader {
    getTx(txid: string, opts?: ReadOptions): Promise<ChainResult<Uint8Array>>
    getSpent(txid: string, vout: number, opts?: ReadOptions): Promise<ChainResult<SpentInfo>>
    getTxStatus(txid: string, opts?: ReadOptions): Promise<ChainResult<TxStatusInfo>>
    getProof(txid: string, blockHashHint?: string | null, opts?: ReadOptions): Promise<ChainResult<TscProof>>
    getHeader(hash: string, opts?: ReadOptions): Promise<ChainResult<HeaderInfo>>
}

// ---------------------------------------------------------------------------
// Relay client (SPEC §7.1)

export interface RelayClientOptions {
    /** Absolute URL without trailing slash (`NEXT_PUBLIC_RELAY_URL`). */
    readonly baseUrl: string
    readonly fetch?: FetchLike
    readonly timeoutMs?: number
    /** Device clock in milliseconds (default Date.now); used for `Reservation.localExpiresAt`. */
    readonly now?: () => number
}

function relayErrorFromResponse(status: number, text: string): ChainError {
    const body = parseJson(text)
    if (isRecord(body) && isRecord(body["error"])) {
        const e = body["error"]
        const code = e["code"]
        if (typeof code === "string" && (RELAY_ERROR_CODES as ReadonlyArray<string>).includes(code)) {
            const message = typeof e["message"] === "string" ? e["message"] : code
            const st = e["spendingTxid"]
            return {
                code: code as RelayErrorCode,
                message,
                source: "relay",
                httpStatus: status,
                ...(typeof st === "string" && HEX64.test(st) ? { spendingTxid: st.toLowerCase() } : {}),
            }
        }
    }
    if (status === 404) return { code: "NOT_FOUND", message: "not found", source: "relay", httpStatus: status }
    if (status === 429) return { code: "RATE_LIMITED", message: "rate limited", source: "relay", httpStatus: status }
    if (status >= 500) return { code: "SERVER_ERROR", message: `HTTP ${status}`, source: "relay", httpStatus: status }
    return { code: "HTTP_ERROR", message: `unexpected HTTP ${status}`, source: "relay", httpStatus: status }
}

function badRelay(message: string, detail?: SubmitVerifyErrorCode): { readonly ok: false; readonly error: ChainError } {
    return chainErr("relay", "BAD_RESPONSE", message, detail === undefined ? {} : { detail })
}

function parseHeaderJson(body: unknown, expectedHash: string | null, source: ChainSource): Result<HeaderInfo, string> {
    if (!isRecord(body)) return err("header response is not an object")
    const { hash, height, raw, nextblockhash } = body
    if (typeof hash !== "string" || !HEX64.test(hash)) return err("header hash is not 64 hex")
    if (!isNonNegSafeInt(height)) return err("header height is not a non-negative integer")
    if (typeof raw !== "string" || raw.length !== 160) return err("header raw must be 160 hex characters")
    const rawBytes = fromHex(raw)
    if (rawBytes === null) return err("header raw is not hex")
    const h = hash.toLowerCase()
    if (expectedHash !== null && h !== expectedHash) return err("header hash differs from the requested hash")
    if (blockHashHex(rawBytes) !== h) return err("reverse(H2(raw)) != hash")
    let next: string | null = null
    if (nextblockhash !== null && nextblockhash !== undefined && nextblockhash !== "") {
        if (typeof nextblockhash !== "string" || !HEX64.test(nextblockhash)) return err("nextblockhash is not 64 hex")
        next = nextblockhash.toLowerCase()
    }
    return ok({ hash: h, height, raw: rawBytes, nextBlockHash: next, source })
}

/**
 * Client for the besign relay (SPEC §7.1). All methods return results and
 * never throw on network or data errors.
 */
export class RelayClient implements ChainReader {
    readonly baseUrl: string
    private readonly fetchImpl: FetchLike
    private readonly timeoutMs: number
    private readonly nowMs: () => number

    constructor(opts: RelayClientOptions) {
        if (
            typeof opts.baseUrl !== "string" ||
            !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(opts.baseUrl) ||
            opts.baseUrl.endsWith("/")
        )
            throw new Error("relay baseUrl must be an absolute http(s) URL without a trailing slash")
        this.baseUrl = opts.baseUrl
        this.fetchImpl = opts.fetch ?? defaultFetch()
        this.timeoutMs = opts.timeoutMs ?? NETWORK_TIMEOUT_MS
        this.nowMs = opts.now ?? Date.now
    }

    private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<ChainResult<unknown>> {
        const init: RequestInitLike = { method, headers: { Accept: "application/json" } }
        if (body !== undefined) {
            init.headers = { Accept: "application/json", "Content-Type": "application/json" }
            init.body = JSON.stringify(body)
        }
        const r = await httpRequest(this.fetchImpl, this.baseUrl + path, init, this.timeoutMs, "relay")
        if (!r.ok) return r
        if (r.value.status < 200 || r.value.status > 299)
            return err(relayErrorFromResponse(r.value.status, r.value.text))
        const json = parseJson(r.value.text)
        if (json === undefined) return badRelay("response is not JSON")
        return ok(json)
    }

    private bad(what: string): { readonly ok: false; readonly error: ChainError } {
        return chainErr("relay", "BAD_SHAPE", `${what} must be 64 hex characters`)
    }

    /** GET /v1/health. */
    async health(): Promise<ChainResult<RelayHealth>> {
        const r = await this.call("GET", "/v1/health")
        if (!r.ok) return r
        const b = r.value
        if (!isRecord(b)) return badRelay("health is not an object")
        const { network, sponsorAddress, balanceSat, feeSatPerKb, maxPayloadBytes, maxResponsePayloadBytes } = b
        if (network !== "test" && network !== "mock") return badRelay("health.network must be test or mock")
        if (typeof sponsorAddress !== "string") return badRelay("health.sponsorAddress must be a string")
        if (
            !isNonNegSafeInt(balanceSat) ||
            !isNonNegSafeInt(feeSatPerKb) ||
            !isNonNegSafeInt(maxPayloadBytes) ||
            !isNonNegSafeInt(maxResponsePayloadBytes)
        )
            return badRelay("health numeric fields must be non-negative integers")
        return ok({ network, sponsorAddress, balanceSat, feeSatPerKb, maxPayloadBytes, maxResponsePayloadBytes })
    }

    /**
     * POST /v1/contracts/reserve. `localExpiresAt` is measured on the device clock
     * from the moment the request is sent (the relay's absolute `expiresAt` is on
     * the server clock and is returned as data only).
     */
    async reserve(): Promise<ChainResult<Reservation>> {
        const sentAt = Math.floor(this.nowMs() / 1000)
        const r = await this.call("POST", "/v1/contracts/reserve", {})
        if (!r.ok) return r
        const b = r.value
        if (!isRecord(b) || !isRecord(b["anchor"])) return badRelay("reservation is not an object")
        const { reservationId, expiresAt } = b
        const a = b["anchor"]
        if (typeof reservationId !== "string" || reservationId.length === 0 || reservationId.length > 256)
            return badRelay("reservationId must be a non-empty string")
        if (!isNonNegSafeInt(expiresAt)) return badRelay("expiresAt must be UNIX seconds")
        const { txid, vout, satoshis, lockingScriptHex } = a
        if (typeof txid !== "string" || !HEX64.test(txid)) return badRelay("anchor.txid must be 64 hex")
        if (!isU32(vout)) return badRelay("anchor.vout must be a u32")
        if (!isNonNegSafeInt(satoshis) || satoshis < 1) return badRelay("anchor.satoshis must be ≥ 1")
        if (typeof lockingScriptHex !== "string" || fromHex(lockingScriptHex) === null)
            return badRelay("anchor.lockingScriptHex must be hex")
        const outpoint = outpointFromTxidHex(txid, vout)
        if (outpoint === null) return badRelay("invalid anchor outpoint")
        return ok({
            reservationId,
            anchor: { txid: txid.toLowerCase(), vout, satoshis, lockingScriptHex: lockingScriptHex.toLowerCase() },
            outpoint,
            expiresAt,
            localExpiresAt: sentAt + RESERVATION_TTL_SECONDS,
        })
    }

    /**
     * POST /v1/contracts with the unsigned Tx1, then the mandatory §7.1 answer
     * verification. On BAD_RESPONSE do not show the contract address.
     */
    async submitContract(reservationId: string, rawTx: Uint8Array): Promise<ChainResult<VerifiedSubmission>> {
        const r = await this.call("POST", "/v1/contracts", { reservationId, rawTx: toHex(rawTx) })
        if (!r.ok) return r
        const v = verifyContractSubmission(rawTx, r.value)
        if (!v.ok) return badRelay(`relay answer failed verification: ${v.error.message}`, v.error.code)
        return ok(v.value)
    }

    /** POST /v1/responses with Tx2, then the mandatory §7.1 answer verification. */
    async submitResponse(rawTx: Uint8Array): Promise<ChainResult<VerifiedSubmission>> {
        const r = await this.call("POST", "/v1/responses", { rawTx: toHex(rawTx) })
        if (!r.ok) return r
        const v = verifyResponseSubmission(rawTx, r.value)
        if (!v.ok) return badRelay(`relay answer failed verification: ${v.error.message}`, v.error.code)
        return ok(v.value)
    }

    /** GET /v1/tx/{txid}/hex — raw bytes, verified reverse(H2(raw)) == txid. */
    async getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        const id = normHash(txid)
        if (id === null) return this.bad("txid")
        const r = await this.call("GET", `/v1/tx/${id}/hex`)
        if (!r.ok) return r
        const hex = isRecord(r.value) ? r.value["hex"] : undefined
        const raw = typeof hex === "string" && hex.length > 0 ? fromHex(hex) : null
        if (raw === null) return badRelay("hex is not valid hex")
        if (!rawMatchesTxid(raw, id)) return badRelay("reverse(H2(raw)) != txid")
        return ok(raw)
    }

    /** GET /v1/tx/{txid}/out/{vout}/spent. */
    async getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        const id = normHash(txid)
        if (id === null) return this.bad("txid")
        if (!isU32(vout)) return chainErr("relay", "BAD_SHAPE", "vout must be a u32")
        const r = await this.call("GET", `/v1/tx/${id}/out/${vout}/spent`)
        if (!r.ok) return r
        const b = r.value
        if (!isRecord(b)) return badRelay("spent is not an object")
        if (b["spent"] === false) return ok({ spent: false })
        if (b["spent"] !== true) return badRelay("spent must be a boolean")
        const { txid: st, vin, status } = b
        if (typeof st !== "string" || !HEX64.test(st)) return badRelay("spent.txid must be 64 hex")
        if (!isU32(vin)) return badRelay("spent.vin must be a u32")
        if (status !== "confirmed" && status !== "unconfirmed") return badRelay("spent.status invalid")
        return ok({ spent: true, txid: st.toLowerCase(), vin, status })
    }

    /** GET /v1/tx/{txid}/status. */
    async getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        const id = normHash(txid)
        if (id === null) return this.bad("txid")
        const r = await this.call("GET", `/v1/tx/${id}/status`)
        if (!r.ok) return r
        const b = r.value
        if (!isRecord(b)) return badRelay("status is not an object")
        const { confirmations, blockHeight, blockHash } = b
        if (!isNonNegSafeInt(confirmations)) return badRelay("confirmations must be a non-negative integer")
        if (blockHeight !== undefined && blockHeight !== null && !isNonNegSafeInt(blockHeight))
            return badRelay("blockHeight must be a non-negative integer")
        if (
            blockHash !== undefined &&
            blockHash !== null &&
            blockHash !== "" &&
            (typeof blockHash !== "string" || !HEX64.test(blockHash))
        )
            return badRelay("blockHash must be 64 hex")
        return ok({
            confirmations,
            blockHeight: typeof blockHeight === "number" ? blockHeight : null,
            blockHash: typeof blockHash === "string" && blockHash !== "" ? blockHash.toLowerCase() : null,
        })
    }

    /** GET /v1/tx/{txid}/proof (one TSC proof). */
    async getProof(txid: string): Promise<ChainResult<TscProof>> {
        const id = normHash(txid)
        if (id === null) return this.bad("txid")
        const r = await this.call("GET", `/v1/tx/${id}/proof`)
        if (!r.ok) return r
        const p = parseTscProof(r.value)
        if (p === null) return badRelay("invalid TSC proof")
        if (p.txOrId !== id) return badRelay("proof txOrId differs from txid")
        return ok(p)
    }

    /** GET /v1/header/{hash} — verified reverse(H2(raw)) == hash. */
    async getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        const h = normHash(hash)
        if (h === null) return this.bad("hash")
        const r = await this.call("GET", `/v1/header/${h}`)
        if (!r.ok) return r
        const p = parseHeaderJson(r.value, h, "relay")
        return p.ok ? p : badRelay(p.error)
    }

    /** GET /v1/header/height/{h} — verified reverse(H2(raw)) == hash, height == h. */
    async getHeaderByHeight(height: number): Promise<ChainResult<HeaderInfo>> {
        if (!isNonNegSafeInt(height) || height > 0x7fffffff)
            return chainErr("relay", "BAD_SHAPE", "height must be a non-negative integer")
        const r = await this.call("GET", `/v1/header/height/${height}`)
        if (!r.ok) return r
        const p = parseHeaderJson(r.value, null, "relay")
        if (!p.ok) return badRelay(p.error)
        if (p.value.height !== height) return badRelay("header height differs from the requested height")
        return p
    }

    /** GET /v1/chain/tip. */
    async getChainTip(): Promise<ChainResult<ChainTip>> {
        const r = await this.call("GET", "/v1/chain/tip")
        if (!r.ok) return r
        const b = r.value
        if (!isRecord(b)) return badRelay("tip is not an object")
        const { height, hash } = b
        if (!isNonNegSafeInt(height) || typeof hash !== "string" || !HEX64.test(hash)) return badRelay("invalid tip")
        return ok({ height, hash: hash.toLowerCase() })
    }
}

/** SPEC §7.4: writes are allowed only when the relay's network equals the build-time network. */
export function relayNetworkMatches(health: RelayHealth, buildNetwork: BesignNetwork): boolean {
    return health.network === buildNetwork
}

// ---------------------------------------------------------------------------
// Resend rules (SPEC §7.1)

/**
 * What the client may do after a failed POST:
 * - RESEND_SAME_BYTES: network error, timeout, 5xx, UPSTREAM, BROADCAST_FAILED — resend the identical rawTx only;
 * - REBUILD: BAD_SHAPE, TOO_LARGE, SCRIPT_FAILED, RESERVATION_INVALID — only now may a new Tx (new N/e/K, new reservation) be built;
 * - CONFLICT: another response was recorded first (spendingTxid) — re-run §6;
 * - RETRY_LATER: RATE_LIMITED, NO_FUNDS — retry the identical rawTx later;
 * - STOP: verification failure (BAD_RESPONSE) or unexpected answer — do not show/register the address.
 */
export type SubmitErrorAction = "RESEND_SAME_BYTES" | "REBUILD" | "CONFLICT" | "RETRY_LATER" | "STOP"

export function submitErrorAction(e: ChainError): SubmitErrorAction {
    switch (e.code) {
        case "NETWORK":
        case "TIMEOUT":
        case "SERVER_ERROR":
        case "UPSTREAM":
        case "BROADCAST_FAILED":
            return "RESEND_SAME_BYTES"
        case "BAD_SHAPE":
        case "TOO_LARGE":
        case "SCRIPT_FAILED":
        case "RESERVATION_INVALID":
            return "REBUILD"
        case "CONFLICT":
            return "CONFLICT"
        case "RATE_LIMITED":
        case "NO_FUNDS":
            return "RETRY_LATER"
        default:
            return "STOP"
    }
}

/**
 * A transaction serialised exactly once and kept for (re)sending. The bytes
 * are copied and frozen behind accessors; every send posts the same hex.
 */
export class PreparedSubmission {
    readonly kind: "contract" | "response"
    readonly reservationId: string | null
    readonly rawHex: string
    private readonly bytes: Uint8Array

    constructor(kind: "contract" | "response", rawTx: Uint8Array, reservationId: string | null = null) {
        if (kind === "contract" && (reservationId === null || reservationId.length === 0))
            throw new Error("a contract submission needs its reservationId")
        this.kind = kind
        this.reservationId = reservationId
        this.bytes = rawTx.slice()
        this.rawHex = toHex(this.bytes)
    }

    /** A copy of the bytes. */
    get rawTx(): Uint8Array {
        return this.bytes.slice()
    }

    send(client: RelayClient): Promise<ChainResult<VerifiedSubmission>> {
        return this.kind === "contract"
            ? client.submitContract(this.reservationId!, this.bytes)
            : client.submitResponse(this.bytes)
    }
}

export interface ResendOptions {
    /** Total attempts including the first (default 3). */
    readonly maxAttempts?: number
    /** Delay before attempt n+1 (default [2000, 5000]; the last value repeats). */
    readonly delaysMs?: ReadonlyArray<number>
    readonly sleep?: (ms: number) => Promise<void>
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Send a prepared submission, automatically resending the identical bytes on
 * RESEND_SAME_BYTES errors only. Returns the final result and the attempt count.
 */
export async function sendWithResend(
    submission: PreparedSubmission,
    client: RelayClient,
    opts: ResendOptions = {},
): Promise<{ readonly result: ChainResult<VerifiedSubmission>; readonly attempts: number }> {
    const max = Math.max(1, opts.maxAttempts ?? 3)
    const delays = opts.delaysMs ?? [2000, 5000]
    const sleep = opts.sleep ?? realSleep
    let attempts = 0
    for (;;) {
        attempts++
        const result = await submission.send(client)
        if (result.ok || attempts >= max || submitErrorAction(result.error) !== "RESEND_SAME_BYTES")
            return { result, attempts }
        await sleep(delays[Math.min(attempts - 1, delays.length - 1)] ?? 0)
    }
}

// ---------------------------------------------------------------------------
// WhatsOnChain (SPEC §7.3 step 3, §7.5)

export interface WocClientOptions {
    readonly baseUrl?: string
    readonly fetch?: FetchLike
    readonly timeoutMs?: number
    readonly minIntervalMs?: number
    readonly backoffMs?: ReadonlyArray<number>
    /** Injectable for tests. */
    readonly sleep?: (ms: number) => Promise<void>
    /** Milliseconds clock (default Date.now). */
    readonly now?: () => number
}

/** Serial queue with a minimum interval between request starts. */
class SerialRateLimiter {
    private tail: Promise<unknown> = Promise.resolve()
    private lastStart = Number.NEGATIVE_INFINITY

    constructor(
        private readonly minIntervalMs: number,
        private readonly now: () => number,
        private readonly sleep: (ms: number) => Promise<void>,
    ) {}

    /**
     * Wait for the rate slot; call before every attempt inside a queued task.
     * Resolves to false (and takes no slot) when `signal` aborts first.
     */
    async slot(signal?: AbortSignal): Promise<boolean> {
        const wait = this.lastStart + this.minIntervalMs - this.now()
        if (wait > 0 && !(await sleepUnlessAborted(this.sleep, wait, signal))) return false
        if (signal?.aborted) return false
        this.lastStart = this.now()
        return true
    }

    run<T>(task: () => Promise<T>): Promise<T> {
        const p = this.tail.then(task)
        this.tail = p.catch(() => undefined)
        return p
    }
}

/**
 * Rebuild the 80-byte header from WoC's JSON (SPEC §7.2.2(5)): LE u32 version,
 * prev and merkleroot (display hex reversed), LE u32 time, parseInt(bits,16),
 * LE u32 nonce; the result must hash to `hash`.
 */
export function wocHeaderToRaw(
    json: unknown,
): Result<{ hash: string; height: number; raw: Uint8Array; merkleRoot: string; nextBlockHash: string | null }, string> {
    if (!isRecord(json)) return err("header is not an object")
    const { hash, height, version, previousblockhash, merkleroot, time, bits, nonce, nextblockhash } = json
    if (typeof hash !== "string" || !HEX64.test(hash)) return err("hash is not 64 hex")
    if (!isNonNegSafeInt(height)) return err("height is not a non-negative integer")
    if (typeof version !== "number" || !Number.isInteger(version) || version < -0x80000000 || version > 0xffffffff)
        return err("version is not a 32-bit integer")
    if (typeof merkleroot !== "string" || !HEX64.test(merkleroot)) return err("merkleroot is not 64 hex")
    if (!isU32(time) || !isU32(nonce)) return err("time / nonce are not u32")
    if (typeof bits !== "string" || !/^[0-9a-fA-F]{1,8}$/.test(bits)) return err("bits is not hex")
    let prev: Uint8Array
    if (previousblockhash === undefined || previousblockhash === null || previousblockhash === "") {
        if (height !== 0) return err("previousblockhash missing")
        prev = new Uint8Array(32)
    } else {
        const p = typeof previousblockhash === "string" ? txidHexToInternal(previousblockhash) : null
        if (p === null) return err("previousblockhash is not 64 hex")
        prev = p
    }
    const raw = serializeBlockHeader({
        version: version >>> 0,
        prevHash: prev,
        merkleRoot: txidHexToInternal(merkleroot)!,
        time,
        bits: parseInt(bits, 16),
        nonce,
    })
    const h = hash.toLowerCase()
    if (blockHashHex(raw) !== h) return err("reconstructed header does not hash to hash")
    let next: string | null = null
    if (typeof nextblockhash === "string" && nextblockhash !== "") {
        if (!HEX64.test(nextblockhash)) return err("nextblockhash is not 64 hex")
        next = nextblockhash.toLowerCase()
    }
    return ok({ hash: h, height, raw, merkleRoot: merkleroot.toLowerCase(), nextBlockHash: next })
}

/**
 * Read-only WhatsOnChain testnet client. Requests are serialised with ≥ 500 ms
 * between starts (≤ 2 req/s); TypeError and HTTP 429 back off 1/2/4/8 s.
 * Only txids / block hashes are ever sent. Implements {@link ChainReader} for
 * the §7.5 fallback and provides the §7.3 cross-check (cached per block hash).
 * Every read accepts {@link ReadOptions}: abort the signal when the caller's own
 * time box expires so the abandoned request does not hold the serial queue.
 */
export class WocClient implements ChainReader, AbortableChainReader {
    readonly baseUrl: string
    private readonly fetchImpl: FetchLike
    private readonly timeoutMs: number
    private readonly backoffMs: ReadonlyArray<number>
    private readonly sleep: (ms: number) => Promise<void>
    private readonly limiter: SerialRateLimiter
    private readonly crossCheckCache = new Map<string, CrossCheckHeader>()

    constructor(opts: WocClientOptions = {}) {
        this.baseUrl = opts.baseUrl ?? WOC_TESTNET_BASE_URL
        this.fetchImpl = opts.fetch ?? defaultFetch()
        this.timeoutMs = opts.timeoutMs ?? NETWORK_TIMEOUT_MS
        this.backoffMs = opts.backoffMs ?? WOC_BACKOFF_MS
        this.sleep = opts.sleep ?? realSleep
        this.limiter = new SerialRateLimiter(
            opts.minIntervalMs ?? WOC_MIN_INTERVAL_MS,
            opts.now ?? Date.now,
            this.sleep,
        )
    }

    /**
     * One queued GET with the §7.5 backoff. With `signal`: an abandoned call
     * resolves at once (TIMEOUT, {@link ABANDONED_MESSAGE}); when its turn in the
     * serial queue comes it leaves without taking a rate slot, an in-flight
     * request is cancelled and no further retry / backoff happens — so requests
     * the caller gave up on never hold the queue for later reads.
     */
    private get(path: string, signal?: AbortSignal): Promise<ChainResult<HttpOk>> {
        if (signal?.aborted) return Promise.resolve(abandoned("woc"))
        const task = this.limiter.run(async (): Promise<ChainResult<HttpOk>> => {
            for (let attempt = 0; ; attempt++) {
                if (signal?.aborted || !(await this.limiter.slot(signal))) return abandoned("woc")
                const r = await httpRequest(
                    this.fetchImpl,
                    this.baseUrl + path,
                    { method: "GET", headers: { Accept: "application/json" } },
                    this.timeoutMs,
                    "woc",
                    signal,
                )
                const retryable = (!r.ok && r.error.code === "NETWORK") || (r.ok && r.value.status === 429)
                if (!retryable) return r
                if (attempt >= this.backoffMs.length) {
                    return r.ok ? chainErr("woc", "RATE_LIMITED", "WhatsOnChain rate limit", { httpStatus: 429 }) : r
                }
                if (!(await sleepUnlessAborted(this.sleep, this.backoffMs[attempt]!, signal))) return abandoned("woc")
            }
        })
        return signal === undefined ? task : raceAbort(task, signal, () => abandoned("woc"))
    }

    private static statusError(status: number): ChainError {
        if (status === 404) return { code: "NOT_FOUND", message: "not found", source: "woc", httpStatus: 404 }
        if (status === 429) return { code: "RATE_LIMITED", message: "rate limited", source: "woc", httpStatus: 429 }
        if (status >= 500) return { code: "SERVER_ERROR", message: `HTTP ${status}`, source: "woc", httpStatus: status }
        return { code: "HTTP_ERROR", message: `unexpected HTTP ${status}`, source: "woc", httpStatus: status }
    }

    private static bad(message: string): { readonly ok: false; readonly error: ChainError } {
        return chainErr("woc", "BAD_RESPONSE", message)
    }

    /** GET /tx/{txid}/hex — verified reverse(H2(raw)) == txid. */
    async getTx(txid: string, opts: ReadOptions = {}): Promise<ChainResult<Uint8Array>> {
        const id = normHash(txid)
        if (id === null) return chainErr("woc", "BAD_SHAPE", "txid must be 64 hex characters")
        const r = await this.get(`/tx/${id}/hex`, opts.signal)
        if (!r.ok) return r
        if (r.value.status !== 200) return err(WocClient.statusError(r.value.status))
        const text = r.value.text.trim().replace(/^"|"$/g, "")
        const raw = text.length > 0 ? fromHex(text) : null
        if (raw === null) return WocClient.bad("transaction hex is not valid hex")
        if (!rawMatchesTxid(raw, id)) return WocClient.bad("reverse(H2(raw)) != txid")
        return ok(raw)
    }

    /** GET /tx/{txid}/{vout}/spent — 200 ⇒ spent, 404 only ⇒ unspent, 400 ⇒ NOT_FOUND, else UPSTREAM. */
    async getSpent(txid: string, vout: number, opts: ReadOptions = {}): Promise<ChainResult<SpentInfo>> {
        const id = normHash(txid)
        if (id === null) return chainErr("woc", "BAD_SHAPE", "txid must be 64 hex characters")
        if (!isU32(vout)) return chainErr("woc", "BAD_SHAPE", "vout must be a u32")
        const r = await this.get(`/tx/${id}/${vout}/spent`, opts.signal)
        if (!r.ok) return r
        const { status, text } = r.value
        if (status === 404) return ok({ spent: false })
        if (status === 400) return chainErr("woc", "NOT_FOUND", "unknown transaction", { httpStatus: 400 })
        if (status === 429) return err(WocClient.statusError(429))
        if (status !== 200) return chainErr("woc", "UPSTREAM", `HTTP ${status}`, { httpStatus: status })
        const b = parseJson(text)
        if (!isRecord(b)) return WocClient.bad("spent is not an object")
        const { txid: st, vin, status: s } = b
        if (typeof st !== "string" || !HEX64.test(st)) return WocClient.bad("spent.txid must be 64 hex")
        if (!isU32(vin)) return WocClient.bad("spent.vin must be a u32")
        return ok({ spent: true, txid: st.toLowerCase(), vin, status: s === "confirmed" ? "confirmed" : "unconfirmed" })
    }

    /** GET /tx/hash/{txid} — confirmations (0 when absent), blockhash, blockheight. */
    async getTxStatus(txid: string, opts: ReadOptions = {}): Promise<ChainResult<TxStatusInfo>> {
        const id = normHash(txid)
        if (id === null) return chainErr("woc", "BAD_SHAPE", "txid must be 64 hex characters")
        const r = await this.get(`/tx/hash/${id}`, opts.signal)
        if (!r.ok) return r
        if (r.value.status !== 200) return err(WocClient.statusError(r.value.status))
        const b = parseJson(r.value.text)
        if (!isRecord(b)) return WocClient.bad("status is not an object")
        const conf = b["confirmations"]
        const confirmations = typeof conf === "number" && Number.isSafeInteger(conf) && conf > 0 ? conf : 0
        const bh = b["blockhash"]
        const height = b["blockheight"]
        const blockHash = typeof bh === "string" && HEX64.test(bh) ? bh.toLowerCase() : null
        const blockHeight = isNonNegSafeInt(height) && blockHash !== null ? height : null
        return ok({ confirmations, blockHeight, blockHash })
    }

    /** GET /tx/{txid}/proof/tsc — the element whose target is `blockHashHint`, else the first. */
    async getProof(
        txid: string,
        blockHashHint?: string | null,
        opts: ReadOptions = {},
    ): Promise<ChainResult<TscProof>> {
        const id = normHash(txid)
        if (id === null) return chainErr("woc", "BAD_SHAPE", "txid must be 64 hex characters")
        const r = await this.get(`/tx/${id}/proof/tsc`, opts.signal)
        if (!r.ok) return r
        if (r.value.status !== 200) return err(WocClient.statusError(r.value.status))
        const b = parseJson(r.value.text.trim() === "" ? "null" : r.value.text)
        if (b === null) return chainErr("woc", "NOT_FOUND", "no proof")
        const arr = Array.isArray(b) ? b : [b]
        if (arr.length === 0) return chainErr("woc", "NOT_FOUND", "no proof")
        const hint = blockHashHint?.toLowerCase() ?? null
        const picked =
            (hint !== null
                ? arr.find((x) => isRecord(x) && typeof x["target"] === "string" && x["target"].toLowerCase() === hint)
                : undefined) ?? arr[0]
        const p = parseTscProof(picked)
        if (p === null) return WocClient.bad("invalid TSC proof")
        if (p.txOrId !== id) return WocClient.bad("proof txOrId differs from txid")
        return ok(p)
    }

    private async headerJson(
        hash: string,
        signal?: AbortSignal,
    ): Promise<
        ChainResult<{ hash: string; height: number; raw: Uint8Array; merkleRoot: string; nextBlockHash: string | null }>
    > {
        const h = normHash(hash)
        if (h === null) return chainErr("woc", "BAD_SHAPE", "hash must be 64 hex characters")
        const r = await this.get(`/block/${h}/header`, signal)
        if (!r.ok) return r
        if (r.value.status !== 200) return err(WocClient.statusError(r.value.status))
        const parsed = wocHeaderToRaw(parseJson(r.value.text))
        if (!parsed.ok) return WocClient.bad(parsed.error)
        if (parsed.value.hash !== h) return WocClient.bad("header hash differs from the requested hash")
        return ok(parsed.value)
    }

    /** GET /block/{hash}/header as a verified {@link HeaderInfo} (source 'woc'). */
    async getHeader(hash: string, opts: ReadOptions = {}): Promise<ChainResult<HeaderInfo>> {
        const r = await this.headerJson(hash, opts.signal)
        if (!r.ok) return r
        const { hash: h, height, raw, nextBlockHash } = r.value
        return ok({ hash: h, height, raw, nextBlockHash, source: "woc" })
    }

    /**
     * SPEC §7.3 step 3 independent cross-check: WoC's hash / merkleroot / height
     * for a block hash (only the hash is sent). Successful answers are cached
     * per block hash.
     */
    async crossCheckHeader(hash: string, opts: ReadOptions = {}): Promise<ChainResult<CrossCheckHeader>> {
        const key = hash.toLowerCase()
        const cached = this.crossCheckCache.get(key)
        if (cached !== undefined) return ok(cached)
        const r = await this.headerJson(key, opts.signal)
        if (!r.ok) return r
        const v: CrossCheckHeader = { hash: r.value.hash, height: r.value.height, merkleRoot: r.value.merkleRoot }
        this.crossCheckCache.set(key, v)
        return ok(v)
    }

    /** GET /chain/info → tip. */
    async getChainTip(opts: ReadOptions = {}): Promise<ChainResult<ChainTip>> {
        const r = await this.get("/chain/info", opts.signal)
        if (!r.ok) return r
        if (r.value.status !== 200) return err(WocClient.statusError(r.value.status))
        const b = parseJson(r.value.text)
        if (!isRecord(b)) return WocClient.bad("chain info is not an object")
        const { blocks, bestblockhash } = b
        if (!isNonNegSafeInt(blocks) || typeof bestblockhash !== "string" || !HEX64.test(bestblockhash))
            return WocClient.bad("invalid chain info")
        return ok({ height: blocks, hash: bestblockhash.toLowerCase() })
    }
}

// ---------------------------------------------------------------------------
// Relay-first reader with WoC fallback (SPEC §7.5)

/**
 * §7.5: fall back to WoC only when the relay fetch failed with a TypeError
 * (NETWORK), a 5xx (incl. UPSTREAM/NO_FUNDS/…), or 429. Timeouts are treated
 * like network failures. Answers such as 404 NOT_FOUND are authoritative.
 */
export function shouldFallBackToWoc(e: ChainError): boolean {
    if (e.code === "NETWORK" || e.code === "TIMEOUT" || e.code === "SERVER_ERROR" || e.code === "RATE_LIMITED")
        return true
    return e.httpStatus !== undefined && e.httpStatus >= 500
}

export interface FallbackReaderOptions {
    /** Build-time network; no fallback in mock builds. */
    readonly network: BesignNetwork
    /**
     * Called once per fallback attempt, before the WoC read (with the relay error
     * that caused it). Whether WoC then served the read is {@link FallbackChainReader.fallbackUsed};
     * show the banner 「リレー停止中（WhatsOnChain から読み取り）」 from that, not from this call.
     */
    readonly onFallback?: (method: keyof ChainReader, cause: ChainError) => void
}

/** Relay first; WoC (read-only) when {@link shouldFallBackToWoc} and the build is not mock. */
export class FallbackChainReader implements ChainReader {
    private used = false

    constructor(
        private readonly primary: ChainReader,
        private readonly fallback: ChainReader | null,
        private readonly opts: FallbackReaderOptions,
    ) {}

    /** True once any read was served (successfully answered) by the fallback. */
    get fallbackUsed(): boolean {
        return this.used
    }

    private async route<T>(
        method: keyof ChainReader,
        a: () => Promise<ChainResult<T>>,
        b: (() => Promise<ChainResult<T>>) | null,
    ): Promise<ChainResult<T>> {
        const r = await a()
        if (r.ok || b === null || this.opts.network === "mock" || !shouldFallBackToWoc(r.error)) return r
        this.opts.onFallback?.(method, r.error)
        const f = await b()
        if (f.ok) this.used = true
        return f
    }

    getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        const f = this.fallback
        return this.route("getTx", () => this.primary.getTx(txid), f && (() => f.getTx(txid)))
    }

    getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        const f = this.fallback
        return this.route("getSpent", () => this.primary.getSpent(txid, vout), f && (() => f.getSpent(txid, vout)))
    }

    getTxStatus(txid: string): Promise<ChainResult<TxStatusInfo>> {
        const f = this.fallback
        return this.route("getTxStatus", () => this.primary.getTxStatus(txid), f && (() => f.getTxStatus(txid)))
    }

    getProof(txid: string, blockHashHint?: string | null): Promise<ChainResult<TscProof>> {
        const f = this.fallback
        return this.route(
            "getProof",
            () => this.primary.getProof(txid, blockHashHint),
            f && (() => f.getProof(txid, blockHashHint)),
        )
    }

    getHeader(hash: string): Promise<ChainResult<HeaderInfo>> {
        const f = this.fallback
        return this.route("getHeader", () => this.primary.getHeader(hash), f && (() => f.getHeader(hash)))
    }
}
