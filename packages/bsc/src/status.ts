// SPEC §6 — contract address → status, as a pure function over an injected
// chain reader, the caller's key, optional locally stored Tx1/Tx2 and a clock.
// Also used (with a known content key K instead of a private key) by the .bsc
// flow (§9.3).

import type { PrivateKey } from "@bsv/sdk"
import { type ChainError, type ChainReader, readErrorStatus } from "./chain"
import { bytesEqual, fromHex, txidHexToInternal } from "./codec/bytes"
import { encodeOutpoint, normalizeContractId } from "./codec/geometry"
import type { DecodedResponse } from "./codec/response"
import { err, ok, type Result } from "./codec/result"
import { sha256d } from "./crypto/hash"
import { publicKeyOf } from "./crypto/keys"
import { deriveMarkerKeys, markerScriptMatches } from "./crypto/marker"
import {
    type OpenedPayloadC,
    type OpenedPayloadR,
    openPayloadC,
    openPayloadCWithKey,
    openPayloadR,
    payloadCErrorStatus,
} from "./envelope"
import {
    type ContractPlain,
    type ContractStatus,
    type Finality,
    type Inclusion,
    Party,
    type PubKey33,
    type RenderMode,
    type Response,
    ResponseType,
} from "./model"
import type { BesignNetwork } from "./spv/header"
import {
    type CrossCheckHeader,
    type InclusionDeps,
    type InclusionProblem,
    type InclusionReport,
    type SpvFetchResult,
    verifyInclusion,
} from "./spv/inclusion"
import type { TscProof } from "./spv/merkle"
import { extractTx1, findInputsSpending, identifyMarkerSigner, type ParsedTx, parseDataOutput, parseRawTx } from "./tx"

/** SPEC §6 step 5: ACCEPT is EXECUTED when T2 ≤ expiresAt + EXPIRY_GRACE. */
export const EXPIRY_GRACE_SECONDS = 7200
/** SPEC §6 step 5: a local Tx2 counts as SUBMITTED for 10 minutes after submittedAt. */
export const SUBMITTED_WINDOW_SECONDS = 600

/** A transaction stored on the device after a successful, verified POST. */
export interface LocalTx {
    /** Raw bytes or hex. */
    readonly rawTx: Uint8Array | string
    /** UNIX seconds. */
    readonly submittedAt: number
}

export interface TxFinalityInfo {
    /** Display-order txid. */
    readonly txid: string
    /** null = unknown (status lookup failed or skipped). */
    readonly confirmations: number | null
    readonly finality: Finality
    /** §7.3 result; null when not mined / not determinable. */
    readonly inclusion: Inclusion | null
    readonly inclusionProblem: InclusionProblem | null
    /** Verified block (CONFIRMED_2SRC / RELAY_ONLY / MOCK only). */
    readonly blockHash: string | null
    readonly height: number | null
    /** Header time of the verified block (UNIX seconds). */
    readonly blockTime: number | null
}

export type StatusWarningCode =
    | "LOCAL_TX1_IGNORED"
    | "LOCAL_TX2_IGNORED"
    | "TX_STATUS_UNAVAILABLE"
    | "PROOF_UNAVAILABLE"
    | "INCLUSION_FAILED"
    | "EXPIRY_BY_DEVICE_TIME"
    | "SPENT_VIN_MISMATCH"
    | "WOC_FALLBACK"

export interface StatusWarning {
    readonly code: StatusWarningCode
    readonly message: string
}

export type StatusReasonCode =
    | "BAD_ID"
    | "TX1_NOT_FOUND"
    | "TX1_FETCH"
    | "TX1_MALFORMED"
    | "TX1_SHAPE"
    | "PAYLOAD_C"
    | "ANCHOR_MISMATCH"
    | "NOT_IN_META"
    | "MARKER_MISMATCH"
    | "SPENT_QUERY"
    | "TX2_FETCH"
    | "TX2_NOT_SPENDING"
    | "TX2_MALFORMED"
    | "TX2_MULTIPLE_MARKER_INPUTS"
    | "TX2_NO_DATA_OUTPUT"
    | "PAYLOAD_R"

export interface StatusReason {
    readonly code: StatusReasonCode
    readonly message: string
}

export interface StatusReport {
    readonly status: ContractStatus
    /** Normalised contract address (null for BAD_ID). */
    readonly id: string | null
    /** Caller's role, when the key is a party. */
    readonly role: Party | null
    /** Marker check result: MATCH, or SKIPPED (no party key; .bsc without key). */
    readonly markerCheck: "MATCH" | "SKIPPED" | null
    readonly contract?: ContractPlain
    readonly contractPlainBytes?: Uint8Array
    /** Content key K and N (keep in memory only; needed to respond and for .bsc). */
    readonly k?: Uint8Array
    readonly n?: Uint8Array
    readonly markIPub?: PubKey33
    readonly markCPub?: PubKey33
    readonly rawTx1?: Uint8Array
    readonly tx1Source?: "local" | "chain"
    /** Display-order txid of the response transaction (spending or local). */
    readonly txid2?: string
    readonly rawTx2?: Uint8Array
    /** Index of the Tx2 input spending txid1:1. */
    readonly markerInputIndex?: number
    readonly response?: Response
    readonly decodedResponse?: DecodedResponse
    readonly responseBytes?: Uint8Array
    /** INVALID_RESPONSE annotation: whose marker key signed vin[i] (UI may say so; never re-label). */
    readonly invalidResponseSigner?: "issuer" | "counterparty" | null
    readonly tx1: TxFinalityInfo | null
    readonly tx2: TxFinalityInfo | null
    readonly tx1Finality: Finality | null
    readonly tx2Finality: Finality | null
    readonly inclusion1: Inclusion | null
    readonly inclusion2: Inclusion | null
    /** Header time of the verified block containing Tx2 (decides EXECUTED vs LATE_ACCEPT when expiresAt > 0). */
    readonly t2?: number
    /**
     * How the expiry of an ACCEPT was judged: 'block' = verified header time T2;
     * 'device' = device clock (provisional: Tx2 unconfirmed, or mined but its block
     * time unverified while now ≤ expiresAt + grace); 'unknown' = Tx2 is (or may be)
     * mined but its block time could not be verified after expiresAt + grace — the
     * status is then UNAVAILABLE (transient; retry) rather than a guessed LATE_ACCEPT.
     */
    readonly expiryBasis?: "block" | "device" | "unknown"
    /** 「暫定」: terminal states until Tx2 is final, SUBMITTED, device-time expiry decisions. */
    readonly provisional: boolean
    readonly reason?: StatusReason
    readonly warnings: ReadonlyArray<StatusWarning>
}

export interface StatusInput {
    readonly id: string
    readonly priv: PrivateKey
    readonly chain: ChainReader
    /** Build-time network (`NEXT_PUBLIC_BESIGN_NETWORK`). */
    readonly network: BesignNetwork
    /** Independent WoC header lookup (e.g. `(h) => woc.crossCheckHeader(h)`); null ⇒ RELAY_ONLY. */
    readonly crossCheck?: ((hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>) | null
    readonly localTx1?: LocalTx | null
    readonly localTx2?: LocalTx | null
    /** UNIX seconds (default: the device clock). */
    readonly now?: () => number
    /** Run §7.3 inclusion checks (default true). */
    readonly checkInclusion?: boolean
    /**
     * Replaces the §7.3 verifier (default {@link verifyInclusion}). Intended for
     * tests that cannot mine testnet-difficulty headers; production code must not set it.
     */
    readonly inclusionVerifier?: InclusionVerifier
}

export type InclusionVerifier = (txidHex: string, proof: TscProof, deps: InclusionDeps) => Promise<InclusionReport>

export interface TxFinalityDeps {
    readonly chain: ChainReader
    readonly network: BesignNetwork
    readonly crossCheck?: ((hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>) | null
    readonly checkInclusion?: boolean
    readonly inclusionVerifier?: InclusionVerifier
}

/** final ⇔ confirmations ≥ 2 and CONFIRMED_2SRC; 1conf ⇔ ≥ 1 confirmation otherwise. */
export function finalityOf(confirmations: number | null, inclusion: Inclusion | null): Finality {
    if (confirmations === null || confirmations < 1) return "unconfirmed"
    if (confirmations >= 2 && inclusion === "CONFIRMED_2SRC") return "final"
    return "1conf"
}

/**
 * SPEC §9.2 render mode for a status report (null when there is nothing to render).
 * An executed contract is `EXECUTED` as soon as the valid ACCEPT is on the
 * network — block confirmation is not awaited (product decision, 2026-10-12);
 * only an inclusion check that FAILED (chain data disagree) keeps it at
 * `EXECUTED_UNCONFIRMED`.
 */
export function renderModeFor(report: StatusReport): RenderMode | null {
    switch (report.status) {
        case "PENDING":
        case "EXPIRED":
        case "SUBMITTED":
        case "LATE_ACCEPT":
        case "DECLINED":
        case "CANCELLED":
            return report.status
        case "EXECUTED": {
            return report.inclusion2 === "FAILED" ? "EXECUTED_UNCONFIRMED" : "EXECUTED"
        }
        case "INVALID":
        case "INVALID_RESPONSE":
            return report.contract === undefined ? null : "INVALID"
        default:
            return null
    }
}

// ---------------------------------------------------------------------------
// Internals

type MutableReport = { -readonly [K in keyof StatusReport]: StatusReport[K] } & {
    warnings: StatusWarning[]
}

function blankReport(id: string | null): MutableReport {
    return {
        status: "UNAVAILABLE",
        id,
        role: null,
        markerCheck: null,
        tx1: null,
        tx2: null,
        tx1Finality: null,
        tx2Finality: null,
        inclusion1: null,
        inclusion2: null,
        provisional: false,
        warnings: [],
    }
}

function finish(r: MutableReport, chain: ChainReader): StatusReport {
    r.tx1Finality = r.tx1?.finality ?? null
    r.tx2Finality = r.tx2?.finality ?? null
    r.inclusion1 = r.tx1?.inclusion ?? null
    r.inclusion2 = r.tx2?.inclusion ?? null
    const terminal =
        r.status === "EXECUTED" || r.status === "DECLINED" || r.status === "CANCELLED" || r.status === "LATE_ACCEPT"
    r.provisional = r.status === "SUBMITTED" || (terminal && (r.tx2Finality !== "final" || r.expiryBasis === "device"))
    if (
        (chain as { fallbackUsed?: unknown }).fallbackUsed === true &&
        !r.warnings.some((w) => w.code === "WOC_FALLBACK")
    )
        r.warnings.push({ code: "WOC_FALLBACK", message: "relay unavailable; data read from WhatsOnChain" })
    return r
}

function localRaw(t: LocalTx): Uint8Array | null {
    if (typeof t.rawTx === "string") return fromHex(t.rawTx.trim())
    return t.rawTx instanceof Uint8Array ? t.rawTx : null
}

/**
 * SPEC §6 step 6 for one transaction: confirmations from the chain reader,
 * then (when mined) the §7.3 inclusion check on its TSC proof. Lookup failures
 * are reported as warnings and yield `confirmations: null` / `inclusion: null`.
 */
export async function computeTxFinality(
    txid: string,
    deps: TxFinalityDeps,
    warnings: StatusWarning[] = [],
    label = "Tx",
): Promise<TxFinalityInfo> {
    const { chain, network } = deps
    const base = { txid, inclusion: null, inclusionProblem: null, blockHash: null, height: null, blockTime: null }
    if (deps.checkInclusion === false) return { ...base, confirmations: null, finality: "unconfirmed" }
    const st = await chain.getTxStatus(txid)
    if (!st.ok) {
        warnings.push({ code: "TX_STATUS_UNAVAILABLE", message: `${label}: ${st.error.message}` })
        return { ...base, confirmations: null, finality: "unconfirmed" }
    }
    const confirmations = st.value.confirmations
    if (confirmations < 1) return { ...base, confirmations, finality: "unconfirmed" }
    const proof = await chain.getProof(txid, st.value.blockHash)
    if (!proof.ok) {
        warnings.push({ code: "PROOF_UNAVAILABLE", message: `${label}: ${proof.error.message}` })
        return { ...base, confirmations, finality: finalityOf(confirmations, null) }
    }
    const verifier = deps.inclusionVerifier ?? verifyInclusion
    const rep = await verifier(txid, proof.value, {
        network,
        getHeader: (h) => chain.getHeader(h),
        crossCheck: deps.crossCheck ?? null,
    })
    if (rep.inclusion === "FAILED")
        warnings.push({
            code: "INCLUSION_FAILED",
            message: `${label}: ${rep.problem ?? ""} ${rep.message ?? ""}`.trim(),
        })
    else if (rep.inclusion === null)
        // The relay could not supply the block / next header: not determinable (and no block time).
        warnings.push({
            code: "PROOF_UNAVAILABLE",
            message: `${label}: ${rep.problem ?? "HEADER_UNAVAILABLE"} ${rep.message ?? ""}`.trim(),
        })
    return {
        txid,
        confirmations,
        finality: finalityOf(confirmations, rep.inclusion),
        inclusion: rep.inclusion,
        inclusionProblem: rep.problem,
        blockHash: rep.blockHash,
        height: rep.height,
        blockTime: rep.blockTime,
    }
}

/** How the contract is opened and the caller identified. */
export type StatusKey =
    /** SPEC §6: the caller's private key (role required; marker keys recomputed). */
    | { readonly kind: "priv"; readonly priv: PrivateKey }
    /** .bsc (§9.3): known K; role/markers only when `priv` is a party key. */
    | { readonly kind: "contentKey"; readonly k: Uint8Array; readonly priv: PrivateKey | null }

export interface StatusCoreInput extends Omit<StatusInput, "priv"> {
    readonly key: StatusKey
}

interface Tx2Eval {
    readonly parsed: ParsedTx
    readonly inputIndex: number
    readonly opened: OpenedPayloadR
}

interface Tx2Failure {
    readonly status: "INVALID_RESPONSE" | "UNAVAILABLE"
    readonly reason: StatusReason
    readonly parsed?: ParsedTx
    readonly inputIndex?: number
}

async function evaluateTx2(
    raw2: Uint8Array,
    txid1: Uint8Array,
    opened: OpenedPayloadC,
    fromChain: boolean,
): Promise<Result<Tx2Eval, Tx2Failure>> {
    const p = parseRawTx(raw2)
    if (!p.ok) return err({ status: "INVALID_RESPONSE", reason: { code: "TX2_MALFORMED", message: p.error.message } })
    const parsed = p.value
    const idx = findInputsSpending(parsed, txid1, 1)
    if (idx.length === 0) {
        return err({
            status: fromChain ? "UNAVAILABLE" : "INVALID_RESPONSE",
            reason: { code: "TX2_NOT_SPENDING", message: "the spending transaction does not spend txid1:1" },
            parsed,
        })
    }
    if (idx.length > 1) {
        return err({
            status: "INVALID_RESPONSE",
            reason: { code: "TX2_MULTIPLE_MARKER_INPUTS", message: "more than one input spends txid1:1" },
            parsed,
        })
    }
    const i = idx[0]!
    const out = parsed.outputs[i]
    const payload = out === undefined ? null : parseDataOutput(out)
    if (payload === null) {
        return err({
            status: "INVALID_RESPONSE",
            reason: { code: "TX2_NO_DATA_OUTPUT", message: `vout[${i}] is not a §4.1 data output` },
            parsed,
            inputIndex: i,
        })
    }
    const r = await openPayloadR(payload, { k: opened.k, n: opened.n, contractTxid: txid1, contract: opened.contract })
    if (!r.ok) {
        return err({
            status: "INVALID_RESPONSE",
            reason: { code: "PAYLOAD_R", message: `${r.error.code}: ${r.error.message}` },
            parsed,
            inputIndex: i,
        })
    }
    return ok({ parsed, inputIndex: i, opened: r.value })
}

function applyResponse(r: MutableReport, e: Tx2Eval): void {
    r.txid2 = e.parsed.txidHex
    r.rawTx2 = e.parsed.raw
    r.markerInputIndex = e.inputIndex
    r.decodedResponse = e.opened.response
    r.response = e.opened.response.response
    r.responseBytes = e.opened.responseBytes
}

function isChainNotFound(e: ChainError): boolean {
    return readErrorStatus(e) === "NOT_FOUND"
}

/**
 * SPEC §6 step 5, ACCEPT with expiresAt > 0 (`limit` = expiresAt + EXPIRY_GRACE):
 * - Tx2 mined with a §7.3-verified header → T2 = header time ('block').
 * - Tx2 known to be unconfirmed (0 confirmations) → the device clock, provisional,
 *   re-judged once mined ('device').
 * - Tx2 mined (or its confirmation count unknown) but the block time is not
 *   verified (status/proof/header lookup failed, inclusion FAILED, inclusion
 *   checks skipped): the device clock is never used as T2. While `now ≤ limit`
 *   the ACCEPT is provisionally EXECUTED (a mined T2 cannot be later than now);
 *   after that the outcome is undetermined → UNAVAILABLE ('unknown'), which
 *   callers treat as transient and retry, instead of a LATE_ACCEPT that may be
 *   wrong. Response, contract and Tx2 data stay attached.
 */
function judgeAcceptExpiry(r: MutableReport, tx2: TxFinalityInfo, limit: number, now: number): void {
    const conf = tx2.confirmations
    if (conf !== null && conf >= 1 && tx2.blockTime !== null) {
        r.expiryBasis = "block"
        r.status = tx2.blockTime <= limit ? "EXECUTED" : "LATE_ACCEPT"
        return
    }
    if (conf === 0) {
        r.expiryBasis = "device"
        r.warnings.push({
            code: "EXPIRY_BY_DEVICE_TIME",
            message: "Tx2 is unconfirmed; expiry judged with the device clock (provisional)",
        })
        r.status = now <= limit ? "EXECUTED" : "LATE_ACCEPT"
        return
    }
    if (now <= limit) {
        r.expiryBasis = "device"
        r.warnings.push({
            code: "EXPIRY_BY_DEVICE_TIME",
            message: "Tx2 block time not verified; the device clock is still within expiresAt + grace (provisional)",
        })
        r.status = "EXECUTED"
        return
    }
    r.expiryBasis = "unknown"
    r.status = "UNAVAILABLE"
    r.reason = {
        code: "TX2_FETCH",
        message:
            conf === null
                ? "Tx2 confirmations/block time could not be verified; whether it was mined by expiresAt + grace is undetermined (retry later)"
                : "Tx2 is mined but its block time could not be verified; whether it was mined by expiresAt + grace is undetermined (retry later)",
    }
}

/**
 * Status determination core shared by {@link determineStatus} (private key)
 * and the .bsc flow (content key). Never throws on untrusted data.
 */
export async function determineStatusCore(input: StatusCoreInput): Promise<StatusReport> {
    const now = input.now ?? (() => Math.floor(Date.now() / 1000))
    const { chain } = input
    const finalityDeps: TxFinalityDeps = {
        chain,
        network: input.network,
        crossCheck: input.crossCheck ?? null,
        checkInclusion: input.checkInclusion ?? true,
        ...(input.inclusionVerifier ? { inclusionVerifier: input.inclusionVerifier } : {}),
    }

    // 0. id
    const id = normalizeContractId(input.id)
    if (id === null) {
        const r = blankReport(null)
        r.status = "BAD_ID"
        r.reason = { code: "BAD_ID", message: "contract address must be 64 hex characters" }
        return finish(r, chain)
    }
    const r = blankReport(id)
    const txid1 = txidHexToInternal(id)!

    // 1. Tx1
    let raw1: Uint8Array | null = null
    if (input.localTx1 !== undefined && input.localTx1 !== null) {
        const lr = localRaw(input.localTx1)
        if (lr !== null && bytesEqual(txidOfBytes(lr), txid1)) {
            raw1 = lr
            r.tx1Source = "local"
        } else {
            r.warnings.push({ code: "LOCAL_TX1_IGNORED", message: "stored Tx1 does not match the contract address" })
        }
    }
    if (raw1 === null) {
        const g = await chain.getTx(id)
        if (!g.ok) {
            r.status = isChainNotFound(g.error) ? "NOT_FOUND" : "UNAVAILABLE"
            r.reason = { code: isChainNotFound(g.error) ? "TX1_NOT_FOUND" : "TX1_FETCH", message: g.error.message }
            return finish(r, chain)
        }
        if (!bytesEqual(txidOfBytes(g.value), txid1)) {
            r.reason = { code: "TX1_FETCH", message: "txid(raw) != id" }
            return finish(r, chain)
        }
        raw1 = g.value
        r.tx1Source = "chain"
    }
    r.rawTx1 = raw1
    const p1 = parseRawTx(raw1)
    if (!p1.ok) {
        r.status = "NOT_A_CONTRACT"
        r.reason = { code: "TX1_MALFORMED", message: p1.error.message }
        return finish(r, chain)
    }
    const tx1 = p1.value
    const shape = extractTx1(tx1)
    if (!shape.ok) {
        r.status = "NOT_A_CONTRACT"
        r.reason = { code: "TX1_SHAPE", message: shape.error.message }
        return finish(r, chain)
    }

    const withTx1Finality = async (): Promise<void> => {
        r.tx1 = await computeTxFinality(id, finalityDeps, r.warnings, "Tx1")
    }

    // 2–3. unwrap, decrypt, decode, VERIFY sigI
    const opened =
        input.key.kind === "priv"
            ? await openPayloadC(shape.value.payloadC, input.key.priv)
            : await openPayloadCWithKey(shape.value.payloadC, input.key.k)
    if (!opened.ok) {
        const st = payloadCErrorStatus(opened.error.code)
        r.status = st
        r.reason = { code: "PAYLOAD_C", message: `${opened.error.code}: ${opened.error.message}` }
        if (st !== "NOT_A_CONTRACT") await withTx1Finality()
        return finish(r, chain)
    }
    const o = opened.value
    r.contract = o.contract
    r.contractPlainBytes = o.contractPlainBytes
    r.k = o.k
    r.n = o.n
    const meta = o.contract.doc.meta

    // 4. anchor, role, markers
    if (!bytesEqual(encodeOutpoint(meta.anchor), encodeOutpoint(shape.value.anchor))) {
        r.status = "INVALID"
        r.reason = { code: "ANCHOR_MISMATCH", message: "META.anchor differs from Tx1 vin0" }
        await withTx1Finality()
        return finish(r, chain)
    }
    const keyPriv = input.key.priv
    let role: Party | null = null
    if (input.key.kind === "priv") {
        role = o.role
    } else if (keyPriv !== null) {
        const myPub = publicKeyOf(keyPriv)
        role = bytesEqual(myPub, meta.issuerPub)
            ? Party.Issuer
            : bytesEqual(myPub, meta.counterpartyPub)
              ? Party.Counterparty
              : null
    }
    r.role = role
    if (role === null) {
        if (input.key.kind === "priv") {
            r.status = "INVALID"
            r.reason = {
                code: "NOT_IN_META",
                message: "the key matches neither META.issuerPub nor META.counterpartyPub",
            }
            await withTx1Finality()
            return finish(r, chain)
        }
        r.markerCheck = "SKIPPED"
    } else {
        const other = role === Party.Issuer ? meta.counterpartyPub : meta.issuerPub
        const mk = deriveMarkerKeys(role, keyPriv!, other, o.n)
        if (!markerScriptMatches(shape.value.markerScript, mk.markIPub, mk.markCPub)) {
            r.status = "INVALID"
            r.reason = { code: "MARKER_MISMATCH", message: "vout1 marker keys differ from the recomputed keys" }
            await withTx1Finality()
            return finish(r, chain)
        }
        r.markerCheck = "MATCH"
        r.markIPub = mk.markIPub
        r.markCPub = mk.markCPub
    }

    // 5. spent(id, 1)
    const spent = await chain.getSpent(id, 1)
    if (!spent.ok) {
        r.status = "UNAVAILABLE"
        r.reason = { code: "SPENT_QUERY", message: spent.error.message }
        await withTx1Finality()
        return finish(r, chain)
    }
    const t = now()
    if (!spent.value.spent) {
        if (input.localTx2 !== undefined && input.localTx2 !== null) {
            const lt2 = input.localTx2
            const lr = localRaw(lt2)
            const lp = lr === null ? null : parseRawTx(lr)
            const spendsMarker = lp !== null && lp.ok && findInputsSpending(lp.value, txid1, 1).length > 0
            const fresh = Number.isFinite(lt2.submittedAt) && t - lt2.submittedAt <= SUBMITTED_WINDOW_SECONDS
            if (spendsMarker && fresh && lr !== null) {
                const e = await evaluateTx2(lr, txid1, o, false)
                if (e.ok) {
                    r.status = "SUBMITTED"
                    applyResponse(r, e.value)
                    r.tx2 = {
                        txid: e.value.parsed.txidHex,
                        confirmations: null,
                        finality: "unconfirmed",
                        inclusion: null,
                        inclusionProblem: null,
                        blockHash: null,
                        height: null,
                        blockTime: null,
                    }
                    await withTx1Finality()
                    return finish(r, chain)
                }
                r.warnings.push({
                    code: "LOCAL_TX2_IGNORED",
                    message: `stored Tx2 failed the response checks (${e.error.reason.code})`,
                })
            } else if (lr === null || lp === null || !lp.ok || !spendsMarker) {
                r.warnings.push({ code: "LOCAL_TX2_IGNORED", message: "stored Tx2 does not spend txid1:1" })
            }
        }
        r.status = meta.expiresAt > 0 && t > meta.expiresAt ? "EXPIRED" : "PENDING"
        await withTx1Finality()
        return finish(r, chain)
    }

    const s = spent.value
    const g2 = await chain.getTx(s.txid)
    if (!g2.ok) {
        r.status = "UNAVAILABLE"
        r.reason = { code: "TX2_FETCH", message: g2.error.message }
        r.txid2 = s.txid
        await withTx1Finality()
        return finish(r, chain)
    }
    if (!bytesEqual(txidOfBytes(g2.value), txidHexToInternal(s.txid)!)) {
        r.status = "UNAVAILABLE"
        r.reason = { code: "TX2_FETCH", message: "txid(raw) != spent.txid" }
        r.txid2 = s.txid
        await withTx1Finality()
        return finish(r, chain)
    }
    r.txid2 = s.txid
    r.rawTx2 = g2.value
    const e = await evaluateTx2(g2.value, txid1, o, true)
    if (!e.ok) {
        r.status = e.error.status
        r.reason = e.error.reason
        if (e.error.inputIndex !== undefined) r.markerInputIndex = e.error.inputIndex
        if (e.error.status === "INVALID_RESPONSE") {
            if (
                e.error.parsed !== undefined &&
                e.error.inputIndex !== undefined &&
                r.markIPub !== undefined &&
                r.markCPub !== undefined
            ) {
                r.invalidResponseSigner = identifyMarkerSigner(
                    e.error.parsed,
                    e.error.inputIndex,
                    shape.value.markerScript,
                    r.markIPub,
                    r.markCPub,
                )
            }
            r.tx2 = await computeTxFinality(s.txid, finalityDeps, r.warnings, "Tx2")
        }
        await withTx1Finality()
        return finish(r, chain)
    }
    applyResponse(r, e.value)
    if (s.vin !== e.value.inputIndex)
        r.warnings.push({
            code: "SPENT_VIN_MISMATCH",
            message: `spent.vin ${s.vin} differs from the marker input ${e.value.inputIndex}`,
        })
    r.tx2 = await computeTxFinality(s.txid, finalityDeps, r.warnings, "Tx2")
    if ((r.tx2.confirmations ?? 0) >= 1 && r.tx2.blockTime !== null) r.t2 = r.tx2.blockTime
    const resp = e.value.opened.response.response
    if (resp.type === ResponseType.Accept) {
        if (meta.expiresAt === 0) {
            r.status = "EXECUTED"
        } else {
            judgeAcceptExpiry(r, r.tx2, meta.expiresAt + EXPIRY_GRACE_SECONDS, t)
        }
    } else if (resp.type === ResponseType.Decline) {
        r.status = "DECLINED"
    } else {
        r.status = "CANCELLED"
    }
    await withTx1Finality()
    return finish(r, chain)
}

function txidOfBytes(raw: Uint8Array): Uint8Array {
    return sha256d(raw)
}

/**
 * SPEC §6 status determination for contract address `id` with the caller's
 * private key. Pure apart from the injected chain reader and clock.
 */
export function determineStatus(input: StatusInput): Promise<StatusReport> {
    const { priv, ...rest } = input
    return determineStatusCore({ ...rest, key: { kind: "priv", priv } })
}
