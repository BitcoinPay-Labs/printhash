// High-level flows used by the web app:
//   createContract  — Doc → sigI → Payload_C → unsigned Tx1 for a reservation (SPEC §8.2)
//   respond         — Response → Payload_R → Tx2 (0xC3) (SPEC §5.3, §8.3)
//   submit*         — POST + §7.1 verification, producing the localTx records (§8.5)
//   makeBsc/openBsc — the .bsc file with all §9.3 cross-checks
//
// Nothing here stores keys or plaintext; K / N / marker keys are returned to
// the caller, who must keep them in memory only.

import type { PrivateKey } from "@bsv/sdk"
import {
    type ChainError,
    type ChainReader,
    type ChainResult,
    type HeaderInfo,
    PreparedSubmission,
    type RelayClient,
    type ResendOptions,
    type Reservation,
    type SpentInfo,
    sendWithResend,
    type TxStatusInfo,
} from "./chain"
import { type BscFile, encodeBscFile } from "./codec/bscfile"
import { bytesEqual, txidHexToInternal, txidInternalToHex } from "./codec/bytes"
import { buildContractPlain } from "./codec/contract"
import { buildResponse, type DecodedResponse } from "./codec/response"
import { type CodecError, err, ok, type Result } from "./codec/result"
import { sha256d } from "./crypto/hash"
import { publicKeyOf } from "./crypto/keys"
import { deriveMarkerKeys, markerLockingScript, markerScriptMatches } from "./crypto/marker"
import {
    buildPayloadC,
    buildPayloadR,
    compress,
    MAX_PAYLOAD_BYTES,
    openBscFile,
    PAYLOAD_C_HEADER_BYTES,
    paddedLength,
} from "./envelope"
import { type ContractPlain, type Doc, type Fill, type Meta, Party, type PubKey33, ResponseType } from "./model"
import type { BesignNetwork } from "./spv/header"
import type { CrossCheckHeader, SpvFetchResult } from "./spv/inclusion"
import type { TscProof } from "./spv/merkle"
import { determineStatusCore, type LocalTx, type StatusReport } from "./status"
import {
    type BuiltTx,
    type BuiltTx2,
    bscTxInspector,
    buildTx2,
    buildUnsignedTx1,
    extractTx1,
    findMarkerInput,
    parseRawTx,
    type VerifiedSubmission,
} from "./tx"

const AEAD_TAG_BYTES = 16

// ---------------------------------------------------------------------------
// createContract

/** A Doc before the anchor is known (META.anchor comes from the reservation). */
export type DocDraft = Omit<Doc, "meta"> & { readonly meta: Omit<Meta, "anchor"> }

export interface CreateContractInput {
    readonly issuerPriv: PrivateKey
    readonly doc: DocDraft
    /**
     * From `RelayClient.reserve()`. Only `localExpiresAt` (device clock) is used
     * for the expiry pre-check; the relay's absolute `expiresAt` (server clock)
     * is never compared with `now`. Without `localExpiresAt` there is no
     * pre-check and the relay decides (RESERVATION_INVALID ⇒ rebuild, §7.1).
     */
    readonly reservation: Pick<Reservation, "reservationId" | "outpoint"> &
        Partial<Pick<Reservation, "expiresAt" | "localExpiresAt">>
    /** UNIX seconds on the same device clock as `reservation.localExpiresAt` (default Date.now). */
    readonly now?: () => number
}

export interface CreatedContract {
    readonly reservationId: string
    readonly doc: Doc
    readonly contract: ContractPlain
    readonly contractPlainBytes: Uint8Array
    readonly payloadC: Uint8Array
    /** Content key K and N — memory only (needed for .bsc and K_R). */
    readonly k: Uint8Array
    readonly n: Uint8Array
    readonly markIPub: PubKey33
    readonly markCPub: PubKey33
    readonly markerScript: Uint8Array
    /** The unsigned Tx1 (serialised once). */
    readonly tx1: BuiltTx
    /** Send/resend exactly these bytes. */
    readonly submission: PreparedSubmission
    readonly payloadBytes: number
    readonly maxPayloadBytes: number
}

export type CreateContractErrorCode = "RESERVATION_EXPIRED" | "INVALID_DOC" | "BAD_SIGNATURE" | "TOO_LARGE" | "TX_BUILD"

export interface CreateContractError {
    readonly code: CreateContractErrorCode
    readonly message: string
    readonly codec?: CodecError
}

const defaultNow = (): number => Math.floor(Date.now() / 1000)

function withAnchor(draft: DocDraft, anchor: Meta["anchor"]): Doc {
    return { ...draft, meta: { ...draft.meta, anchor } }
}

/**
 * Issuer flow after "署名して送信" (SPEC §8.2 review): Doc (with META.anchor =
 * reserved outpoint) → validate/encode → sigI → Payload_C (fresh N/e/K/iv) →
 * marker keys → unsigned Tx1. Rejects a reservation whose device-clock
 * deadline (`localExpiresAt`) has passed; clock skew against the relay is
 * irrelevant because the relay's `expiresAt` is not compared with `now`.
 */
export async function createContract(
    input: CreateContractInput,
): Promise<Result<CreatedContract, CreateContractError>> {
    const deadline = input.reservation.localExpiresAt
    if (deadline !== undefined && !((input.now ?? defaultNow)() < deadline))
        return err({ code: "RESERVATION_EXPIRED", message: "the anchor reservation has expired; reserve again" })
    const doc = withAnchor(input.doc, input.reservation.outpoint)
    const cp = buildContractPlain(doc, input.issuerPriv)
    if (!cp.ok) {
        const tooLarge = cp.error.path === "contract"
        return err({ code: tooLarge ? "TOO_LARGE" : "INVALID_DOC", message: cp.error.message, codec: cp.error })
    }
    const pc = await buildPayloadC(cp.value.bytes)
    if (!pc.ok) {
        const code = pc.error.code === "INVALID_CONTENT" ? "INVALID_DOC" : pc.error.code
        return err({ code, message: pc.error.message, ...(pc.error.codec ? { codec: pc.error.codec } : {}) })
    }
    const mk = deriveMarkerKeys(Party.Issuer, input.issuerPriv, doc.meta.counterpartyPub, pc.value.n)
    const markerScript = markerLockingScript(mk.markIPub, mk.markCPub)
    const tx1 = buildUnsignedTx1({ anchor: doc.meta.anchor, payloadC: pc.value.payload, markerScript })
    if (!tx1.ok)
        return err({ code: tx1.error.code === "TOO_LARGE" ? "TOO_LARGE" : "TX_BUILD", message: tx1.error.message })
    return ok({
        reservationId: input.reservation.reservationId,
        doc,
        contract: pc.value.contract,
        contractPlainBytes: cp.value.bytes,
        payloadC: pc.value.payload,
        k: pc.value.k,
        n: pc.value.n,
        markIPub: mk.markIPub,
        markCPub: mk.markCPub,
        markerScript,
        tx1: tx1.value,
        submission: new PreparedSubmission("contract", tx1.value.raw, input.reservation.reservationId),
        payloadBytes: pc.value.payload.length,
        maxPayloadBytes: MAX_PAYLOAD_BYTES,
    })
}

export interface PayloadEstimate {
    readonly contractPlainBytes: number
    readonly compressedBytes: number
    /** Exact Payload_C size (header + padded ciphertext + tag). */
    readonly payloadBytes: number
    readonly maxPayloadBytes: number
    readonly fits: boolean
}

/**
 * Review-step size display (SPEC §8.2): the exact Payload_C size for this Doc.
 * The anchor is fixed-size, so a placeholder anchor gives the same padded size
 * except in the rare case where the compressed length crosses a 1 KiB bucket.
 */
export function estimatePayloadC(
    doc: DocDraft,
    issuerPriv: PrivateKey,
    anchor: Meta["anchor"] = { txid: new Uint8Array(32), vout: 0 },
): Result<PayloadEstimate, CodecError> {
    const cp = buildContractPlain(withAnchor(doc, anchor), issuerPriv)
    if (!cp.ok) return cp
    const z = compress(cp.value.bytes)
    const payloadBytes = PAYLOAD_C_HEADER_BYTES + paddedLength("contract", z.length) + AEAD_TAG_BYTES
    return ok({
        contractPlainBytes: cp.value.bytes.length,
        compressedBytes: z.length,
        payloadBytes,
        maxPayloadBytes: MAX_PAYLOAD_BYTES,
        fits: payloadBytes <= MAX_PAYLOAD_BYTES,
    })
}

// ---------------------------------------------------------------------------
// Submission (POST + §7.1 verification) and local records

export interface SubmittedTx {
    /** Locally computed display txid (Tx1: the contract address). */
    readonly txid: string
    readonly verified: VerifiedSubmission
    /** Store as localTx1 / localTx2 (§8.5 index). */
    readonly local: LocalTx & { readonly rawTx: string }
}

export interface SubmitOptions extends ResendOptions {
    readonly now?: () => number
}

async function submitPrepared(
    client: RelayClient,
    submission: PreparedSubmission,
    opts: SubmitOptions,
): Promise<ChainResult<SubmittedTx>> {
    const { result } = await sendWithResend(submission, client, opts)
    if (!result.ok) return result
    const v = result.value
    return ok({ txid: v.txidHex, verified: v, local: { rawTx: v.rawHex, submittedAt: (opts.now ?? defaultNow)() } })
}

/**
 * POST /v1/contracts with the prepared unsigned Tx1, resending identical bytes
 * on transient failures, and verify the answer (§7.1). Only on success may the
 * contract address be shown and registered.
 */
export function submitContract(
    client: RelayClient,
    created: Pick<CreatedContract, "submission">,
    opts: SubmitOptions = {},
): Promise<ChainResult<SubmittedTx>> {
    return submitPrepared(client, created.submission, opts)
}

/** POST /v1/responses with the prepared Tx2 (same resend/verification rules). */
export function submitResponse(
    client: RelayClient,
    prepared: Pick<PreparedResponse, "submission">,
    opts: SubmitOptions = {},
): Promise<ChainResult<SubmittedTx>> {
    return submitPrepared(client, prepared.submission, opts)
}

// ---------------------------------------------------------------------------
// respond

export interface RespondInput {
    readonly priv: PrivateKey
    /** Display-order txid1. */
    readonly txid1: string
    /** Tx1 raw bytes (e.g. StatusReport.rawTx1). */
    readonly rawTx1: Uint8Array
    /** Decrypted contract and keys (e.g. from a StatusReport). */
    readonly contract: ContractPlain
    readonly k: Uint8Array
    readonly n: Uint8Array
    readonly type: ResponseType
    /** Signer-declared UNIX seconds (display only). */
    readonly signedAt: number
    /** Counterparty fills (ACCEPT only). */
    readonly fills?: ReadonlyArray<Fill>
    /** 0..500 characters (DECLINE/CANCEL). */
    readonly reason?: string
    /** When given, spent(txid1, 1) is re-queried first (SPEC §8.3) and a spent marker aborts. */
    readonly chain?: ChainReader | null
}

export interface PreparedResponse {
    readonly role: Party
    readonly response: DecodedResponse
    readonly responseBytes: Uint8Array
    readonly payloadR: Uint8Array
    readonly tx2: BuiltTx2
    /** Send/resend exactly these bytes. Once sent, the response cannot be withdrawn. */
    readonly submission: PreparedSubmission
}

export type RespondErrorCode =
    | "BAD_TXID"
    | "TX1_MISMATCH"
    | "NOT_A_PARTY"
    | "WRONG_ROLE"
    | "MARKER_MISMATCH"
    | "ALREADY_SPENT"
    | "UNAVAILABLE"
    | "INVALID_RESPONSE"
    | "TOO_LARGE"
    | "TX_BUILD"

export interface RespondError {
    readonly code: RespondErrorCode
    readonly message: string
    readonly codec?: CodecError
    /** ALREADY_SPENT: the spending transaction (re-run §6). */
    readonly spendingTxid?: string
    readonly chainError?: ChainError
}

/** The pieces of a StatusReport needed by {@link respond}, or null if the report lacks them. */
export function respondContextFromStatus(
    report: StatusReport,
): Pick<RespondInput, "txid1" | "rawTx1" | "contract" | "k" | "n"> | null {
    if (
        report.id === null ||
        report.rawTx1 === undefined ||
        report.contract === undefined ||
        report.k === undefined ||
        report.n === undefined
    )
        return null
    return { txid1: report.id, rawTx1: report.rawTx1, contract: report.contract, k: report.k, n: report.n }
}

/**
 * Build a response: ACCEPT/DECLINE by the counterparty (markC_priv), CANCEL by
 * the issuer (markI_priv). Checks Tx1 ↔ txid1, the caller's role, the marker
 * script, optionally that txid1:1 is still unspent, then Response → sigR →
 * Payload_R (fresh iv) → Tx2 with the 0xC3 signature.
 */
export async function respond(input: RespondInput): Promise<Result<PreparedResponse, RespondError>> {
    const txid1 = txidHexToInternal(input.txid1.trim())
    if (txid1 === null) return err({ code: "BAD_TXID", message: "txid1 must be 64 hex characters" })
    if (!bytesEqual(sha256d(input.rawTx1), txid1))
        return err({ code: "TX1_MISMATCH", message: "rawTx1 does not hash to txid1" })
    const p1 = parseRawTx(input.rawTx1)
    if (!p1.ok) return err({ code: "TX1_MISMATCH", message: p1.error.message })
    const shape = extractTx1(p1.value)
    if (!shape.ok) return err({ code: "TX1_MISMATCH", message: shape.error.message })

    const meta = input.contract.doc.meta
    const myPub = publicKeyOf(input.priv)
    const role = bytesEqual(myPub, meta.issuerPub)
        ? Party.Issuer
        : bytesEqual(myPub, meta.counterpartyPub)
          ? Party.Counterparty
          : null
    if (role === null) return err({ code: "NOT_A_PARTY", message: "the key is not a party to this contract" })
    const needed = input.type === ResponseType.Cancel ? Party.Issuer : Party.Counterparty
    if (role !== needed)
        return err({
            code: "WRONG_ROLE",
            message:
                input.type === ResponseType.Cancel
                    ? "only the issuer can cancel"
                    : "only the counterparty can accept or decline",
        })
    const other = role === Party.Issuer ? meta.counterpartyPub : meta.issuerPub
    const mk = deriveMarkerKeys(role, input.priv, other, input.n)
    if (!markerScriptMatches(shape.value.markerScript, mk.markIPub, mk.markCPub))
        return err({ code: "MARKER_MISMATCH", message: "Tx1 marker keys differ from the recomputed keys" })

    if (input.chain !== undefined && input.chain !== null) {
        const s: ChainResult<SpentInfo> = await input.chain.getSpent(txidInternalToHex(txid1), 1)
        if (!s.ok) return err({ code: "UNAVAILABLE", message: s.error.message, chainError: s.error })
        if (s.value.spent)
            return err({
                code: "ALREADY_SPENT",
                message: "a response is already recorded; re-run the status check",
                spendingTxid: s.value.txid,
            })
    }

    const resp = buildResponse(
        { type: input.type, signedAt: input.signedAt, fills: input.fills ?? [], reason: input.reason ?? "" },
        { contract: input.contract, contractTxid: txid1 },
        input.priv,
    )
    if (!resp.ok) return err({ code: "INVALID_RESPONSE", message: resp.error.message, codec: resp.error })
    const pr = await buildPayloadR(resp.value.bytes, {
        k: input.k,
        n: input.n,
        contractTxid: txid1,
        contract: input.contract,
    })
    if (!pr.ok) {
        return err({
            code: pr.error.code === "TOO_LARGE" ? "TOO_LARGE" : "INVALID_RESPONSE",
            message: pr.error.message,
            ...(pr.error.codec ? { codec: pr.error.codec } : {}),
        })
    }
    const tx2 = buildTx2({
        txid1,
        markerScript: shape.value.markerScript,
        payloadR: pr.value.payload,
        markPriv: mk.ownMarkPriv,
    })
    if (!tx2.ok)
        return err({ code: tx2.error.code === "TOO_LARGE" ? "TOO_LARGE" : "TX_BUILD", message: tx2.error.message })
    return ok({
        role,
        response: resp.value,
        responseBytes: resp.value.bytes,
        payloadR: pr.value.payload,
        tx2: tx2.value,
        submission: new PreparedSubmission("response", tx2.value.raw),
    })
}

// ---------------------------------------------------------------------------
// .bsc (SPEC §9.3)

export interface MakeBscInput {
    /** Display-order txid1 (must equal reverse(H2(rawTx1))). */
    readonly txid1: string
    readonly k: Uint8Array
    readonly contractPlainBytes: Uint8Array
    /** The final (relay-signed) Tx1. */
    readonly rawTx1: Uint8Array
    readonly response?: { readonly responseBytes: Uint8Array; readonly rawTx2: Uint8Array } | null
}

/** Encode a .bsc file (txid2 = H2(rawTx2)); the output is re-decoded before returning. */
export function makeBsc(input: MakeBscInput): Result<Uint8Array, CodecError> {
    const txid1 = txidHexToInternal(input.txid1.trim())
    if (txid1 === null) return err({ rule: "RANGE", path: "txid1", message: "txid1 must be 64 hex characters" })
    const resp = input.response ?? null
    return encodeBscFile({
        txid1,
        txid2: resp === null ? null : sha256d(resp.rawTx2),
        k: input.k,
        contractPlainBytes: input.contractPlainBytes,
        responseBytes: resp === null ? null : resp.responseBytes,
        rawTx1: input.rawTx1,
        rawTx2: resp === null ? null : resp.rawTx2,
    })
}

/**
 * .bsc from a status report (any state with a decrypted contract). The
 * response is included only when the report carries one from the chain
 * (not for SUBMITTED, whose Tx2 is not yet on chain).
 */
export function makeBscFromStatus(report: StatusReport): Result<Uint8Array, CodecError> {
    if (
        report.id === null ||
        report.rawTx1 === undefined ||
        report.k === undefined ||
        report.contractPlainBytes === undefined
    )
        return err({ rule: "FRAME", path: "status", message: "the report has no decrypted contract" })
    const withResponse =
        report.status !== "SUBMITTED" && report.responseBytes !== undefined && report.rawTx2 !== undefined
    return makeBsc({
        txid1: report.id,
        k: report.k,
        contractPlainBytes: report.contractPlainBytes,
        rawTx1: report.rawTx1,
        response: withResponse ? { responseBytes: report.responseBytes!, rawTx2: report.rawTx2! } : null,
    })
}

/** A read-only ChainReader answering from a .bsc file (no confirmations, proofs or headers). */
class BscFileChainReader implements ChainReader {
    constructor(private readonly file: BscFile) {}

    private notFound(): { readonly ok: false; readonly error: ChainError } {
        return err({ code: "NOT_FOUND", message: "not in the .bsc file", source: "relay" })
    }

    async getTx(txid: string): Promise<ChainResult<Uint8Array>> {
        const id = txid.toLowerCase()
        if (id === txidInternalToHex(this.file.txid1)) return ok(this.file.rawTx1)
        if (this.file.txid2 !== null && this.file.rawTx2 !== null && id === txidInternalToHex(this.file.txid2))
            return ok(this.file.rawTx2)
        return this.notFound()
    }

    async getSpent(txid: string, vout: number): Promise<ChainResult<SpentInfo>> {
        if (txid.toLowerCase() !== txidInternalToHex(this.file.txid1) || vout !== 1) return this.notFound()
        if (this.file.txid2 === null || this.file.rawTx2 === null) return ok({ spent: false })
        const p = parseRawTx(this.file.rawTx2)
        const vin = p.ok ? (findMarkerInput(p.value, this.file.txid1) ?? 0) : 0
        return ok({ spent: true, txid: txidInternalToHex(this.file.txid2), vin, status: "unconfirmed" })
    }

    async getTxStatus(): Promise<ChainResult<TxStatusInfo>> {
        return this.notFound()
    }

    async getProof(): Promise<ChainResult<TscProof>> {
        return this.notFound()
    }

    async getHeader(): Promise<ChainResult<HeaderInfo>> {
        return this.notFound()
    }
}

export type BscChainCheck =
    /** No chain reader supplied: show 「オンチェーン未確認」. */
    | "NOT_CHECKED"
    /** Tx1 fetched and identical, spent(txid1,1).txid == txid2 (or unspent with no response). */
    | "CONFIRMED"
    | "TX1_NOT_FOUND"
    | "TX1_MISMATCH"
    /** The chain shows a different (or newer) spending state than the file. */
    | "SPENT_MISMATCH"
    | "UNAVAILABLE"

export interface OpenBscInput {
    readonly bytes: Uint8Array
    /** Optional: enables role and marker checks when it is a party key. */
    readonly priv?: PrivateKey | null
    /** Optional: chain confirmation (Tx1 match and spent(txid1,1).txid == txid2). */
    readonly chain?: ChainReader | null
    readonly network: BesignNetwork
    readonly crossCheck?: ((hash: string) => Promise<SpvFetchResult<CrossCheckHeader>>) | null
    /** UNIX seconds. */
    readonly now?: () => number
    readonly checkInclusion?: boolean
}

export interface OpenedBsc {
    readonly file: BscFile
    readonly n: Uint8Array
    readonly txid1: string
    readonly txid2: string | null
    /** The status: from the chain when `onChainConfirmed`, otherwise from the file alone. */
    readonly status: StatusReport
    /** The file-only status (§6 steps 3–5 on the file contents). */
    readonly fileStatus: StatusReport
    readonly chainCheck: BscChainCheck
    /** Only true after a successful chain confirmation; otherwise display 「オンチェーン未確認」. */
    readonly onChainConfirmed: boolean
}

export type OpenBscErrorCode =
    | "DECODE"
    | "TX1_PAYLOAD"
    | "PAYLOAD_C"
    | "CONTRACT_MISMATCH"
    | "TX2_PAYLOAD"
    | "PAYLOAD_R"
    | "RESPONSE_MISMATCH"
    | "INVALID"

export interface OpenBscError {
    readonly code: OpenBscErrorCode
    readonly message: string
}

/**
 * Open a .bsc file (SPEC §9.3): strict decode, txid checks, Payload_C under K
 * equals the stored ContractPlain, Payload_R under K_R equals the stored
 * Response (Tx2 spends txid1:1), then §6 steps 3–5 on the file (marker check
 * only with a party key). With a chain reader, the state is confirmed against
 * the chain (Tx1 identical, spent(txid1,1).txid == txid2) and re-determined
 * from the chain.
 */
export async function openBsc(input: OpenBscInput): Promise<Result<OpenedBsc, OpenBscError>> {
    const opened = await openBscFile(input.bytes, bscTxInspector)
    if (!opened.ok) return err({ code: opened.error.code, message: opened.error.message })
    const file = opened.value.file
    const txid1 = txidInternalToHex(file.txid1)
    const txid2 = file.txid2 === null ? null : txidInternalToHex(file.txid2)
    const key = { kind: "contentKey" as const, k: file.k, priv: input.priv ?? null }
    const fileReader = new BscFileChainReader(file)
    const fileStatus = await determineStatusCore({
        id: txid1,
        chain: fileReader,
        network: input.network,
        crossCheck: null,
        ...(input.now ? { now: input.now } : {}),
        checkInclusion: false,
        key,
    })
    if (
        fileStatus.status === "INVALID" ||
        fileStatus.status === "NOT_A_CONTRACT" ||
        fileStatus.status === "INVALID_RESPONSE"
    ) {
        return err({
            code: "INVALID",
            message: `file contents are ${fileStatus.status}: ${fileStatus.reason?.message ?? ""}`,
        })
    }
    const base = { file, n: opened.value.n, txid1, txid2, fileStatus }
    const chain = input.chain ?? null
    if (chain === null) return ok({ ...base, status: fileStatus, chainCheck: "NOT_CHECKED", onChainConfirmed: false })

    const g = await chain.getTx(txid1)
    if (!g.ok) {
        const chainCheck: BscChainCheck = g.error.code === "NOT_FOUND" ? "TX1_NOT_FOUND" : "UNAVAILABLE"
        return ok({ ...base, status: fileStatus, chainCheck, onChainConfirmed: false })
    }
    if (!bytesEqual(g.value, file.rawTx1))
        return ok({ ...base, status: fileStatus, chainCheck: "TX1_MISMATCH", onChainConfirmed: false })
    const s = await chain.getSpent(txid1, 1)
    if (!s.ok) return ok({ ...base, status: fileStatus, chainCheck: "UNAVAILABLE", onChainConfirmed: false })
    const matches = s.value.spent ? txid2 !== null && s.value.txid === txid2 : txid2 === null
    if (!matches) return ok({ ...base, status: fileStatus, chainCheck: "SPENT_MISMATCH", onChainConfirmed: false })
    const status = await determineStatusCore({
        id: txid1,
        chain,
        network: input.network,
        crossCheck: input.crossCheck ?? null,
        localTx1: { rawTx: file.rawTx1, submittedAt: 0 },
        ...(input.now ? { now: input.now } : {}),
        ...(input.checkInclusion !== undefined ? { checkInclusion: input.checkInclusion } : {}),
        key,
    })
    const confirmed = status.status !== "UNAVAILABLE" && status.status !== "NOT_FOUND"
    return ok({
        ...base,
        status: confirmed ? status : fileStatus,
        chainCheck: confirmed ? "CONFIRMED" : "UNAVAILABLE",
        onChainConfirmed: confirmed,
    })
}
