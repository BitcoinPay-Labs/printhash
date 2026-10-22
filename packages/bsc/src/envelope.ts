// SPEC §3.12 compression / padding / bounded inflate and §4.2–§4.3 on-chain
// payloads (Payload_C, Payload_R), plus the cryptographic half of the .bsc
// file checks (§9.3).

import { PrivateKey } from "@bsv/sdk"
import { deflateSync, Inflate } from "fflate"
import { type BscFile, decodeBscFile } from "./codec/bscfile"
import { asciiBytes, bytesEqual, compareBytes, concatBytes } from "./codec/bytes"
import { decodeContractPlain, verifyContractPlain } from "./codec/contract"
import { LIMIT, MAX_PAYLOAD_BYTES, MAX_RESPONSE_PAYLOAD_BYTES } from "./codec/limits"
import { type DecodedResponse, decodeResponse, type ResponseBindingErrorCode, verifyResponse } from "./codec/response"
import { type CodecError, err, ok, type Result } from "./codec/result"
import { aeadDecrypt, aeadEncrypt } from "./crypto/aead"
import { ecdh } from "./crypto/ecdh"
import { hkdf } from "./crypto/hash"
import {
    isValidPrivateScalar,
    privateKeyFromBytes,
    privateKeyToBytes,
    publicKeyFromBytes,
    publicKeyOf,
} from "./crypto/keys"
import { randomBytes } from "./crypto/random"
import { T_KEK, T_RESP_KEY, T_WRAP } from "./crypto/tags"
import { type ContractPlain, Party, type PubKey33 } from "./model"

export { LIMIT, MAX_PAYLOAD_BYTES, MAX_RESPONSE_PAYLOAD_BYTES }

export const PAYLOAD_MAGIC = asciiBytes("BSGN")
export const PAYLOAD_VERSION = 1
export const PAYLOAD_TYPE_CONTRACT = 0x01
export const PAYLOAD_TYPE_RESPONSE = 0x02
/** "BSGN" 01 01 || N(16) || E(33) || wrapA(48) || wrapB(48) || iv(12). */
export const PAYLOAD_C_HEADER_BYTES = 163
/** "BSGN" 01 02 || contractTxid(32) || iv(12). */
export const PAYLOAD_R_HEADER_BYTES = 50
/**
 * Inflate input fragment size. SPEC §3.12 requires fragments of ≤ 4096 bytes;
 * 2048 keeps the worst-case live memory of a rejected bomb within LIMIT + 8 MiB
 * (DEFLATE expands at most ~1032×, so one push yields ≤ ~2.1 MB of output and
 * fflate's growable window buffer stays ≤ ~2.7 MB).
 */
export const INFLATE_CHUNK_BYTES = 2048

const ZERO_IV = new Uint8Array(12)

// ---------------------------------------------------------------------------
// Padding (ISO/IEC 7816-4)

export type PadKind = "contract" | "response"

/** P_C(n) = max(2048, ceil((n+1)/1024)·1024); P_R(n) = max(2048, ceil((n+1)/512)·512). */
export function paddedLength(kind: PadKind, n: number): number {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("paddedLength: bad length")
    const unit = kind === "contract" ? 1024 : 512
    return Math.max(2048, Math.ceil((n + 1) / unit) * unit)
}

/** pt = z || 0x80 || 0x00^(P(n)−n−1). */
export function pad(z: Uint8Array, kind: PadKind): Uint8Array {
    const out = new Uint8Array(paddedLength(kind, z.length))
    out.set(z, 0)
    out[z.length] = 0x80
    return out
}

/**
 * Remove padding: strip trailing 0x00, the last remaining byte must be 0x80,
 * and len(pt) must equal P(len(z)). Returns z, or null when malformed.
 */
export function unpad(pt: Uint8Array, kind: PadKind): Uint8Array | null {
    let i = pt.length - 1
    while (i >= 0 && pt[i] === 0x00) i--
    if (i < 0 || pt[i] !== 0x80) return null
    if (pt.length !== paddedLength(kind, i)) return null
    return pt.slice(0, i)
}

// ---------------------------------------------------------------------------
// Compression

/** fflate deflateSync(x, {level: 9}) — raw DEFLATE. */
export function compress(data: Uint8Array): Uint8Array {
    return deflateSync(data, { level: 9 })
}

export type InflateErrorCode = "LIMIT_EXCEEDED" | "CORRUPT"

export interface InflateError {
    readonly code: InflateErrorCode
    readonly message: string
}

export interface InflateOptions {
    /** Maximum output size; defaults to LIMIT. */
    readonly limit?: number
    /** Called after each produced output fragment with the running total (diagnostics / tests). */
    readonly onProgress?: (produced: number) => void
}

class InflateLimitExceeded extends Error {}

/**
 * Normative streaming inflate (SPEC §3.12): fflate `Inflate` fed with
 * INFLATE_CHUNK_BYTES (≤ 4096) fragments; aborts as soon as the cumulative
 * output exceeds the limit; the stream must terminate on the last push
 * (truncated streams are rejected). `inflateSync` is never used. Bytes after
 * the end of the final DEFLATE block are ignored by fflate; z is always
 * AEAD-authenticated, so only its author could append them.
 */
export function inflateBounded(z: Uint8Array, opts: InflateOptions = {}): Result<Uint8Array, InflateError> {
    const limit = opts.limit ?? LIMIT
    if (z.length === 0) return err({ code: "CORRUPT", message: "empty deflate stream" })
    const chunks: Uint8Array[] = []
    let total = 0
    let exceeded = false
    const inflater = new Inflate((data: Uint8Array) => {
        total += data.length
        if (total > limit) {
            exceeded = true
            throw new InflateLimitExceeded("inflate limit exceeded")
        }
        if (data.length > 0) chunks.push(data)
        opts.onProgress?.(total)
    })
    try {
        for (let off = 0; off < z.length; off += INFLATE_CHUNK_BYTES) {
            const end = Math.min(z.length, off + INFLATE_CHUNK_BYTES)
            inflater.push(z.subarray(off, end), end === z.length)
        }
    } catch (e) {
        chunks.length = 0
        if (exceeded) return err({ code: "LIMIT_EXCEEDED", message: `decompressed size exceeds ${limit} bytes` })
        return err({
            code: "CORRUPT",
            message: e instanceof Error ? e.message : "corrupt deflate stream",
        })
    }
    if (exceeded) return err({ code: "LIMIT_EXCEEDED", message: `decompressed size exceeds ${limit} bytes` })
    // Concatenate without spreading (the fragment count is unbounded by the API).
    const out = new Uint8Array(total)
    let off = 0
    for (const c of chunks) {
        out.set(c, off)
        off += c.length
    }
    return ok(out)
}

// ---------------------------------------------------------------------------
// Key schedule

/** KEK_P = HKDF(ECDH(·), salt=N, info=T_KEK || E || P_pub). */
export function deriveKek(sharedX: Uint8Array, n: Uint8Array, e: PubKey33, partyPub: PubKey33): Uint8Array {
    return hkdf(sharedX, n, concatBytes(T_KEK, e, partyPub))
}

/** K_R = HKDF(K, salt=N, info=T_RESP_KEY || contractTxid). */
export function deriveResponseKey(k: Uint8Array, n: Uint8Array, contractTxid: Uint8Array): Uint8Array {
    if (k.length !== 32 || n.length !== 16 || contractTxid.length !== 32)
        throw new RangeError("deriveResponseKey: bad input length")
    return hkdf(k, n, concatBytes(T_RESP_KEY, contractTxid))
}

// ---------------------------------------------------------------------------
// Payload headers

export interface PayloadCHeader {
    readonly n: Uint8Array
    /** E = e·G, 33 bytes (not validated as a point here). */
    readonly e: PubKey33
    readonly wrapA: Uint8Array
    readonly wrapB: Uint8Array
    readonly iv: Uint8Array
    /** AAD = payload[0:163]. */
    readonly header: Uint8Array
    readonly ct: Uint8Array
}

function hasPrefix(payload: Uint8Array, type: number): boolean {
    return (
        payload.length >= 6 &&
        payload[0] === PAYLOAD_MAGIC[0] &&
        payload[1] === PAYLOAD_MAGIC[1] &&
        payload[2] === PAYLOAD_MAGIC[2] &&
        payload[3] === PAYLOAD_MAGIC[3] &&
        payload[4] === PAYLOAD_VERSION &&
        payload[5] === type
    )
}

/** True iff the bytes start with `BSGN 01 01`. */
export function isPayloadCPrefix(payload: Uint8Array): boolean {
    return hasPrefix(payload, PAYLOAD_TYPE_CONTRACT)
}

/** True iff the bytes start with `BSGN 01 02`. */
export function isPayloadRPrefix(payload: Uint8Array): boolean {
    return hasPrefix(payload, PAYLOAD_TYPE_RESPONSE)
}

/** Split a Payload_C into its fields (null if the prefix or header length is wrong). */
export function parsePayloadCHeader(payload: Uint8Array): PayloadCHeader | null {
    if (!isPayloadCPrefix(payload) || payload.length < PAYLOAD_C_HEADER_BYTES) return null
    return {
        n: payload.slice(6, 22),
        e: payload.slice(22, 55),
        wrapA: payload.slice(55, 103),
        wrapB: payload.slice(103, 151),
        iv: payload.slice(151, 163),
        header: payload.slice(0, PAYLOAD_C_HEADER_BYTES),
        ct: payload.slice(PAYLOAD_C_HEADER_BYTES),
    }
}

export interface PayloadRHeader {
    /** txid1, internal byte order. */
    readonly contractTxid: Uint8Array
    readonly iv: Uint8Array
    /** AAD = payload[0:50]. */
    readonly header: Uint8Array
    readonly ct: Uint8Array
}

/** Split a Payload_R into its fields (null if the prefix or header length is wrong). */
export function parsePayloadRHeader(payload: Uint8Array): PayloadRHeader | null {
    if (!isPayloadRPrefix(payload) || payload.length < PAYLOAD_R_HEADER_BYTES) return null
    return {
        contractTxid: payload.slice(6, 38),
        iv: payload.slice(38, 50),
        header: payload.slice(0, PAYLOAD_R_HEADER_BYTES),
        ct: payload.slice(PAYLOAD_R_HEADER_BYTES),
    }
}

// ---------------------------------------------------------------------------
// Build errors

export type EnvelopeBuildErrorCode =
    /** ContractPlain / Response failed strict decoding (§3.13) or binding checks. */
    | "INVALID_CONTENT"
    /** sigI / sigR does not verify. */
    | "BAD_SIGNATURE"
    /** Plaintext > LIMIT or payload > MAX_PAYLOAD_BYTES / MAX_RESPONSE_PAYLOAD_BYTES. */
    | "TOO_LARGE"

export interface EnvelopeBuildError {
    readonly code: EnvelopeBuildErrorCode
    readonly message: string
    readonly codec?: CodecError
}

// ---------------------------------------------------------------------------
// Payload_C

export interface PayloadCSecrets {
    /** 16 bytes. */
    readonly n: Uint8Array
    /** Ephemeral scalar e (32-byte big-endian, 1 ≤ e ≤ n−1). */
    readonly e: Uint8Array
    /** Content key K, 32 bytes. */
    readonly k: Uint8Array
    /** 12 bytes. */
    readonly iv: Uint8Array
}

export interface BuiltPayloadC {
    readonly payload: Uint8Array
    /** Content key K — keep for K_R derivation and the .bsc file; never send to the relay. */
    readonly k: Uint8Array
    readonly n: Uint8Array
    readonly contract: ContractPlain
}

async function computeWraps(
    s: PayloadCSecrets,
    parties: readonly [PubKey33, PubKey33],
): Promise<{ E: PubKey33; wraps: Uint8Array[] }> {
    const ePriv = privateKeyFromBytes(s.e)
    if (ePriv === null) throw new RangeError("ephemeral scalar out of range")
    const E = publicKeyOf(ePriv)
    const wrapAad = concatBytes(T_WRAP, s.n)
    const wraps: Uint8Array[] = []
    for (const partyPub of parties) {
        const kek = deriveKek(ecdh(ePriv, partyPub), s.n, E, partyPub)
        wraps.push(await aeadEncrypt(kek, ZERO_IV, wrapAad, s.k))
    }
    wraps.sort(compareBytes)
    return { E, wraps }
}

async function sealPayloadC(
    contractPlainBytes: Uint8Array,
    contract: ContractPlain,
    s: PayloadCSecrets,
    wipeEphemeral: boolean,
): Promise<Uint8Array> {
    const { E, wraps } = await computeWraps(s, [contract.doc.meta.issuerPub, contract.doc.meta.counterpartyPub])
    // SPEC §4.2: e is discarded right after the wraps are computed.
    if (wipeEphemeral) s.e.fill(0)
    const header = concatBytes(
        PAYLOAD_MAGIC,
        Uint8Array.of(PAYLOAD_VERSION, PAYLOAD_TYPE_CONTRACT),
        s.n,
        E,
        wraps[0]!,
        wraps[1]!,
        s.iv,
    )
    const ct = await aeadEncrypt(s.k, s.iv, header, pad(compress(contractPlainBytes), "contract"))
    return concatBytes(header, ct)
}

function checkSecrets(s: PayloadCSecrets): void {
    if (s.n.length !== 16 || s.k.length !== 32 || s.iv.length !== 12 || !isValidPrivateScalar(s.e)) {
        throw new RangeError("invalid Payload_C secrets")
    }
}

async function buildPayloadCWith(
    contractPlainBytes: Uint8Array,
    secrets: () => PayloadCSecrets,
    wipeEphemeral: boolean,
): Promise<Result<BuiltPayloadC, EnvelopeBuildError>> {
    if (contractPlainBytes.length > LIMIT)
        return err({ code: "TOO_LARGE", message: `ContractPlain exceeds LIMIT (${LIMIT})` })
    const dec = decodeContractPlain(contractPlainBytes)
    if (!dec.ok) return err({ code: "INVALID_CONTENT", message: dec.error.message, codec: dec.error })
    if (!verifyContractPlain(dec.value)) return err({ code: "BAD_SIGNATURE", message: "sigI does not verify" })
    const s = secrets()
    checkSecrets(s)
    const payload = await sealPayloadC(contractPlainBytes, dec.value, s, wipeEphemeral)
    if (payload.length > MAX_PAYLOAD_BYTES) {
        return err({
            code: "TOO_LARGE",
            message: `Payload_C is ${payload.length} bytes (max ${MAX_PAYLOAD_BYTES})`,
        })
    }
    return ok({ payload, k: s.k, n: s.n, contract: dec.value })
}

function freshEphemeralScalar(): Uint8Array {
    for (let i = 0; i < 8; i++) {
        const b = privateKeyToBytes(PrivateKey.fromRandom())
        if (isValidPrivateScalar(b)) return b
    }
    throw new Error("could not generate an ephemeral key")
}

/**
 * Build Payload_C (SPEC §4.2) for an encoded, issuer-signed ContractPlain.
 * N, e, K and iv are generated here from the CSPRNG for every call; the
 * bytes of e are zeroed right after the wraps are computed. The ContractPlain is strictly
 * decoded and sigI verified first; nothing invalid is ever encrypted.
 */
export async function buildPayloadC(
    contractPlainBytes: Uint8Array,
): Promise<Result<BuiltPayloadC, EnvelopeBuildError>> {
    return buildPayloadCWith(
        contractPlainBytes,
        () => ({
            n: randomBytes(16),
            e: freshEphemeralScalar(),
            k: randomBytes(32),
            iv: randomBytes(12),
        }),
        true,
    )
}

export type PayloadCOpenErrorCode =
    /** Not `BSGN 01 01` or shorter than the 163-byte header → status NOT_A_CONTRACT. */
    | "NOT_PAYLOAD_C"
    /** Neither wrap opens with the caller's key → status NOT_A_PARTY. */
    | "NOT_A_PARTY"
    /** The remaining codes → status INVALID. */
    | "DECRYPT"
    | "PADDING"
    | "INFLATE"
    | "DECODE"
    | "BAD_SIGNATURE"

export interface PayloadCOpenError {
    readonly code: PayloadCOpenErrorCode
    readonly message: string
    readonly codec?: CodecError
}

/** Map an open error to the SPEC §6 status name. */
export function payloadCErrorStatus(code: PayloadCOpenErrorCode): "NOT_A_CONTRACT" | "NOT_A_PARTY" | "INVALID" {
    if (code === "NOT_PAYLOAD_C") return "NOT_A_CONTRACT"
    if (code === "NOT_A_PARTY") return "NOT_A_PARTY"
    return "INVALID"
}

export interface OpenedPayloadC {
    readonly contract: ContractPlain
    /** Exact decompressed ContractPlain bytes. */
    readonly contractPlainBytes: Uint8Array
    readonly k: Uint8Array
    readonly n: Uint8Array
    readonly e: PubKey33
    /**
     * Caller's role from META (issuerPub / counterpartyPub). null when opened
     * with K only, or when the caller's key matches neither (status INVALID per §6 step 4).
     */
    readonly role: Party | null
}

async function decryptContractBody(
    h: PayloadCHeader,
    k: Uint8Array,
): Promise<Result<{ contract: ContractPlain; bytes: Uint8Array }, PayloadCOpenError>> {
    const pt = await aeadDecrypt(k, h.iv, h.header, h.ct)
    if (pt === null) return err({ code: "DECRYPT", message: "content authentication failed" })
    const z = unpad(pt, "contract")
    if (z === null) return err({ code: "PADDING", message: "invalid padding" })
    const inflated = inflateBounded(z)
    if (!inflated.ok) return err({ code: "INFLATE", message: inflated.error.message })
    const dec = decodeContractPlain(inflated.value)
    if (!dec.ok) return err({ code: "DECODE", message: dec.error.message, codec: dec.error })
    if (!verifyContractPlain(dec.value)) return err({ code: "BAD_SIGNATURE", message: "sigI does not verify" })
    return ok({ contract: dec.value, bytes: inflated.value })
}

/**
 * Open Payload_C with the caller's private key (SPEC §4.2, §6 steps 2–3):
 * unwrap K (wrapA then wrapB), decrypt, check padding, bounded inflate,
 * strict decode, VERIFY sigI. Never throws on untrusted input.
 */
export async function openPayloadC(
    payload: Uint8Array,
    priv: PrivateKey,
): Promise<Result<OpenedPayloadC, PayloadCOpenError>> {
    const h = parsePayloadCHeader(payload)
    if (h === null) return err({ code: "NOT_PAYLOAD_C", message: "not a Payload_C" })
    const myPub = publicKeyOf(priv)
    let k: Uint8Array | null = null
    if (publicKeyFromBytes(h.e) !== null) {
        const kek = deriveKek(ecdh(priv, h.e), h.n, h.e, myPub)
        const aad = concatBytes(T_WRAP, h.n)
        for (const wrap of [h.wrapA, h.wrapB]) {
            const cand = await aeadDecrypt(kek, ZERO_IV, aad, wrap)
            if (cand !== null && cand.length === 32) {
                k = cand
                break
            }
        }
    }
    if (k === null) return err({ code: "NOT_A_PARTY", message: "no key wrap opens with this key" })
    const body = await decryptContractBody(h, k)
    if (!body.ok) return body
    const meta = body.value.contract.doc.meta
    const role = bytesEqual(myPub, meta.issuerPub)
        ? Party.Issuer
        : bytesEqual(myPub, meta.counterpartyPub)
          ? Party.Counterparty
          : null
    return ok({
        contract: body.value.contract,
        contractPlainBytes: body.value.bytes,
        k,
        n: h.n,
        e: h.e,
        role,
    })
}

/** Open Payload_C with a known content key K (e.g. from a .bsc file). `role` is null. */
export async function openPayloadCWithKey(
    payload: Uint8Array,
    k: Uint8Array,
): Promise<Result<OpenedPayloadC, PayloadCOpenError>> {
    const h = parsePayloadCHeader(payload)
    if (h === null) return err({ code: "NOT_PAYLOAD_C", message: "not a Payload_C" })
    if (k.length !== 32) return err({ code: "DECRYPT", message: "K must be 32 bytes" })
    const body = await decryptContractBody(h, k)
    if (!body.ok) return body
    return ok({
        contract: body.value.contract,
        contractPlainBytes: body.value.bytes,
        k: k.slice(),
        n: h.n,
        e: h.e,
        role: null,
    })
}

// ---------------------------------------------------------------------------
// Payload_R

export interface PayloadRContext {
    /** Content key K of the contract. */
    readonly k: Uint8Array
    /** N from Payload_C. */
    readonly n: Uint8Array
    /** txid1, internal byte order. */
    readonly contractTxid: Uint8Array
    /** The decoded, sigI-verified contract. */
    readonly contract: ContractPlain
}

export interface BuiltPayloadR {
    readonly payload: Uint8Array
    readonly response: DecodedResponse
}

async function sealPayloadR(responseBytes: Uint8Array, ctx: PayloadRContext, iv: Uint8Array): Promise<Uint8Array> {
    if (iv.length !== 12) throw new RangeError("iv must be 12 bytes")
    const kR = deriveResponseKey(ctx.k, ctx.n, ctx.contractTxid)
    const header = concatBytes(
        PAYLOAD_MAGIC,
        Uint8Array.of(PAYLOAD_VERSION, PAYLOAD_TYPE_RESPONSE),
        ctx.contractTxid,
        iv,
    )
    const ct = await aeadEncrypt(kR, iv, header, pad(compress(responseBytes), "response"))
    return concatBytes(header, ct)
}

async function buildPayloadRWith(
    responseBytes: Uint8Array,
    ctx: PayloadRContext,
    iv: () => Uint8Array,
): Promise<Result<BuiltPayloadR, EnvelopeBuildError>> {
    if (responseBytes.length > LIMIT) return err({ code: "TOO_LARGE", message: `Response exceeds LIMIT (${LIMIT})` })
    const dec = decodeResponse(responseBytes, ctx.contract.doc)
    if (!dec.ok) return err({ code: "INVALID_CONTENT", message: dec.error.message, codec: dec.error })
    const bound = verifyResponse(dec.value, ctx)
    if (!bound.ok) {
        return err({
            code: bound.error.code === "BAD_SIGNATURE" ? "BAD_SIGNATURE" : "INVALID_CONTENT",
            message: bound.error.message,
        })
    }
    const payload = await sealPayloadR(responseBytes, ctx, iv())
    if (payload.length > MAX_RESPONSE_PAYLOAD_BYTES) {
        return err({
            code: "TOO_LARGE",
            message: `Payload_R is ${payload.length} bytes (max ${MAX_RESPONSE_PAYLOAD_BYTES})`,
        })
    }
    return ok({ payload, response: dec.value })
}

/**
 * Build Payload_R (SPEC §4.3) for an encoded, signed Response. The Response is
 * strictly decoded against the Doc and fully verified (binding + sigR) first;
 * iv is fresh from the CSPRNG.
 */
export async function buildPayloadR(
    responseBytes: Uint8Array,
    ctx: PayloadRContext,
): Promise<Result<BuiltPayloadR, EnvelopeBuildError>> {
    return buildPayloadRWith(responseBytes, ctx, () => randomBytes(12))
}

export type PayloadROpenErrorCode =
    | "NOT_PAYLOAD_R"
    | "TXID_MISMATCH"
    | "DECRYPT"
    | "PADDING"
    | "INFLATE"
    | "DECODE"
    | "BINDING"

/** Every Payload_R open error maps to status INVALID_RESPONSE. */
export interface PayloadROpenError {
    readonly code: PayloadROpenErrorCode
    readonly message: string
    readonly codec?: CodecError
    readonly binding?: ResponseBindingErrorCode
}

export interface OpenedPayloadR {
    readonly response: DecodedResponse
    /** Exact decompressed Response bytes. */
    readonly responseBytes: Uint8Array
}

/**
 * Open Payload_R (SPEC §4.3, §6 step 5): header contractTxid == txid1, decrypt
 * with K_R, padding, bounded inflate, strict decode against the Doc, and the
 * binding checks (contractTxid, D, signerPub by type, VERIFY sigR). Never throws
 * on untrusted input.
 */
export async function openPayloadR(
    payload: Uint8Array,
    ctx: PayloadRContext,
): Promise<Result<OpenedPayloadR, PayloadROpenError>> {
    const h = parsePayloadRHeader(payload)
    if (h === null) return err({ code: "NOT_PAYLOAD_R", message: "not a Payload_R" })
    if (!bytesEqual(h.contractTxid, ctx.contractTxid))
        return err({ code: "TXID_MISMATCH", message: "Payload_R contractTxid differs from txid1" })
    const kR = deriveResponseKey(ctx.k, ctx.n, ctx.contractTxid)
    const pt = await aeadDecrypt(kR, h.iv, h.header, h.ct)
    if (pt === null) return err({ code: "DECRYPT", message: "response authentication failed" })
    const z = unpad(pt, "response")
    if (z === null) return err({ code: "PADDING", message: "invalid padding" })
    const inflated = inflateBounded(z)
    if (!inflated.ok) return err({ code: "INFLATE", message: inflated.error.message })
    const dec = decodeResponse(inflated.value, ctx.contract.doc)
    if (!dec.ok) return err({ code: "DECODE", message: dec.error.message, codec: dec.error })
    const bound = verifyResponse(dec.value, ctx)
    if (!bound.ok) return err({ code: "BINDING", message: bound.error.message, binding: bound.error.code })
    return ok({ response: dec.value, responseBytes: inflated.value })
}

// ---------------------------------------------------------------------------
// .bsc cryptographic cross-checks (SPEC §9.3)

/**
 * Transaction access needed by {@link openBscFile}; implemented by the tx module
 * (strict §4.1 data-output parsing lives there).
 */
export interface BscTxInspector {
    /** Payload_C pushed by Tx1 vout0 (strict §4.1 parse), or null. */
    payloadC(rawTx1: Uint8Array): Uint8Array | null
    /**
     * Payload_R of the output paired with the unique input of rawTx2 that spends
     * txid1:1 (strict §4.1 parse), or null when there is no such input/output.
     */
    payloadR(rawTx2: Uint8Array, txid1: Uint8Array): Uint8Array | null
}

export type BscOpenErrorCode =
    | "DECODE"
    | "TX1_PAYLOAD"
    | "PAYLOAD_C"
    | "CONTRACT_MISMATCH"
    | "TX2_PAYLOAD"
    | "PAYLOAD_R"
    | "RESPONSE_MISMATCH"

export interface BscOpenError {
    readonly code: BscOpenErrorCode
    readonly message: string
    readonly codec?: CodecError
}

export interface OpenedBscFile {
    readonly file: BscFile
    /** N from Payload_C (needed for marker-key derivation). */
    readonly n: Uint8Array
}

/**
 * Decode a .bsc file and perform its cryptographic cross-checks: the Payload_C
 * of rawTx1 opened with K must give exactly the stored ContractPlain (sigI
 * verified); when a response exists, the Payload_R of rawTx2 (input spending
 * txid1:1) opened with K_R must give exactly the stored Response, fully
 * verified. State determination and chain confirmation are left to the caller.
 */
export async function openBscFile(
    bytes: Uint8Array,
    inspector: BscTxInspector,
): Promise<Result<OpenedBscFile, BscOpenError>> {
    const dec = decodeBscFile(bytes)
    if (!dec.ok) return err({ code: "DECODE", message: dec.error.message, codec: dec.error })
    const file = dec.value
    let pc: Uint8Array | null
    try {
        pc = inspector.payloadC(file.rawTx1)
    } catch {
        pc = null
    }
    if (pc === null) return err({ code: "TX1_PAYLOAD", message: "rawTx1 does not carry a Payload_C" })
    const opened = await openPayloadCWithKey(pc, file.k)
    if (!opened.ok) return err({ code: "PAYLOAD_C", message: `${opened.error.code}: ${opened.error.message}` })
    if (!bytesEqual(opened.value.contractPlainBytes, file.contractPlainBytes)) {
        return err({
            code: "CONTRACT_MISMATCH",
            message: "decrypted ContractPlain differs from the file",
        })
    }
    if (file.rawTx2 !== null && file.responseBytes !== null) {
        let pr: Uint8Array | null
        try {
            pr = inspector.payloadR(file.rawTx2, file.txid1)
        } catch {
            pr = null
        }
        if (pr === null)
            return err({
                code: "TX2_PAYLOAD",
                message: "rawTx2 does not spend txid1:1 with a Payload_R",
            })
        const openedR = await openPayloadR(pr, {
            k: file.k,
            n: opened.value.n,
            contractTxid: file.txid1,
            contract: opened.value.contract,
        })
        if (!openedR.ok) return err({ code: "PAYLOAD_R", message: `${openedR.error.code}: ${openedR.error.message}` })
        if (!bytesEqual(openedR.value.responseBytes, file.responseBytes)) {
            return err({
                code: "RESPONSE_MISMATCH",
                message: "decrypted Response differs from the file",
            })
        }
    }
    return ok({ file, n: opened.value.n })
}

// ---------------------------------------------------------------------------
// TEST-ONLY hooks

function assertTestRuntime(): void {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    if (env?.["VITEST"] !== "true" && env?.["NODE_ENV"] !== "test") {
        throw new Error("__TEST_ONLY__ envelope hooks are only available in a test runtime")
    }
}

/**
 * TEST-ONLY deterministic secret injection for the normative test vectors
 * (SPEC §4.2 "テストベクタ注入はテストビルドのみ", §11). Not re-exported from
 * the package index; every function throws unless running under a test
 * runner (VITEST=true or NODE_ENV=test). Production code must use
 * {@link buildPayloadC} / {@link buildPayloadR}.
 */
export const __TEST_ONLY__ = {
    async buildPayloadCWithSecrets(
        contractPlainBytes: Uint8Array,
        secrets: PayloadCSecrets,
    ): Promise<Result<BuiltPayloadC, EnvelopeBuildError>> {
        assertTestRuntime()
        return buildPayloadCWith(contractPlainBytes, () => secrets, false)
    },
    async buildPayloadRWithIv(
        responseBytes: Uint8Array,
        ctx: PayloadRContext,
        iv: Uint8Array,
    ): Promise<Result<BuiltPayloadR, EnvelopeBuildError>> {
        assertTestRuntime()
        return buildPayloadRWith(responseBytes, ctx, () => iv)
    },
} as const
