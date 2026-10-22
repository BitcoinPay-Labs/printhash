// SPEC §3.11 Response.
//   R    = H(Response bytes before uv len(sigR))
//   sigR = SIGN(signerPriv, T_COUNTER || contractTxid || D || H(sigI) || R)

import type { PrivateKey } from "@bsv/sdk"
import { sha256 } from "../crypto/hash"
import { publicKeyOf } from "../crypto/keys"
import { sign, verify } from "../crypto/sign"
import { T_COUNTER } from "../crypto/tags"
import { type ContractPlain, type Doc, type Fill, type Response, ResponseType } from "../model"
import { ByteReader, ByteWriter, bytesEqual, concatBytes } from "./bytes"
import { docDigest } from "./contract"
import { readFills, writeFills } from "./fills"
import { LIMIT, REASON_MAX_CHARS } from "./limits"
import { type CodecResult, codecError, DecodeFailure, err, guard, ok, type Result } from "./result"
import { readStr, writeStr } from "./str"
import { validateResponse, validateResponseUnsigned } from "./validate"
import { readUv, writeUv } from "./varint"

export const RESPONSE_VERSION = 1

/** A decoded Response together with the exact bytes needed for verification. */
export interface DecodedResponse {
    readonly response: Response
    /** The full encoded Response. */
    readonly bytes: Uint8Array
    /** Response bytes before `uv len(sigR)`. */
    readonly unsignedBytes: Uint8Array
    /** R = H(unsignedBytes). */
    readonly r: Uint8Array
}

function writeUnsigned(resp: Omit<Response, "sigR">): Uint8Array {
    const w = new ByteWriter(256)
    w.u8(RESPONSE_VERSION)
    w.u8(resp.type)
    w.bytes(resp.contractTxid)
    w.bytes(resp.d)
    writeUv(w, resp.signedAt)
    if (resp.type === ResponseType.Accept) {
        const fw = new ByteWriter(64)
        writeFills(fw, resp.fills)
        writeUv(w, fw.length)
        w.bytes(fw.toBytes())
    } else {
        writeUv(w, 0)
    }
    writeStr(w, resp.reason)
    w.bytes(resp.signerPub)
    return w.toBytes()
}

function appendSig(unsigned: Uint8Array, sigR: Uint8Array): Uint8Array {
    const w = new ByteWriter(unsigned.length + sigR.length + 2)
    w.bytes(unsigned)
    writeUv(w, sigR.length)
    w.bytes(sigR)
    return w.toBytes()
}

/** R = H(unsigned Response bytes). */
export function responseDigest(unsignedBytes: Uint8Array): Uint8Array {
    return sha256(unsignedBytes)
}

/** sigR pre-image: T_COUNTER || contractTxid(internal) || D || H(sigI) || R. */
export function responseSigPreimage(
    contractTxid: Uint8Array,
    d: Uint8Array,
    sigI: Uint8Array,
    r: Uint8Array,
): Uint8Array {
    return concatBytes(T_COUNTER, contractTxid, d, sha256(sigI), r)
}

/** Validate (against the Doc) and canonically encode a Response. */
export function encodeResponse(resp: Response, doc: Doc): CodecResult<DecodedResponse> {
    return guard(() => {
        const v = validateResponse(resp, doc)
        if (!v.ok) return v
        const unsignedBytes = writeUnsigned(resp)
        return ok({
            response: resp,
            bytes: appendSig(unsignedBytes, resp.sigR),
            unsignedBytes,
            r: responseDigest(unsignedBytes),
        })
    })
}

/**
 * Strictly decode a Response in the context of its Doc (SPEC §3.11, §3.13).
 * Never throws. ACCEPT must carry a Fills structure (len ≥ 1); DECLINE/CANCEL
 * must have len(Fills) = 0. Does not check contractTxid / D / sigR — see
 * {@link verifyResponse}.
 */
export function decodeResponse(bytes: Uint8Array, doc: Doc): CodecResult<DecodedResponse> {
    return guard(() => {
        const r = new ByteReader(bytes)
        const version = r.u8("response.version")
        if (version !== RESPONSE_VERSION)
            throw new DecodeFailure("FRAME", "response.version", "Response version must be 1")
        const type = r.u8("response.type")
        if (type !== ResponseType.Accept && type !== ResponseType.Decline && type !== ResponseType.Cancel) {
            throw new DecodeFailure("RANGE", "response.type", "must be 1, 2 or 3")
        }
        const contractTxid = r.bytes(32, "response.contractTxid")
        const d = r.bytes(32, "response.d")
        const signedAt = readUv(r, "response.signedAt")
        const fillsLen = readUv(r, "response.fillsLen")
        const fillsReader = r.sub(fillsLen, "response.fills")
        let fills: Fill[]
        if (type === ResponseType.Accept) {
            if (fillsLen === 0)
                throw new DecodeFailure("FRAME", "response.fills", "ACCEPT must carry a Fills structure")
            fills = readFills(fillsReader, doc.fields.length, "response.fills")
        } else {
            if (fillsLen !== 0)
                throw new DecodeFailure("FILL", "response.fills", "DECLINE/CANCEL must have len(Fills) = 0")
            fills = []
        }
        const reason = readStr(r, "response.reason", 0, REASON_MAX_CHARS)
        const signerPub = r.bytes(33, "response.signerPub")
        const unsignedEnd = r.offset
        const sigLen = readUv(r, "response.sigLen")
        const sigR = r.bytes(sigLen, "response.sigR")
        r.expectEnd("response")
        const response: Response = {
            version: 1,
            type,
            contractTxid,
            d,
            signedAt,
            fills,
            reason,
            signerPub,
            sigR,
        }
        const v = validateResponse(response, doc)
        if (!v.ok) return v
        const unsignedBytes = bytes.slice(0, unsignedEnd)
        if (!bytesEqual(writeUnsigned(response), unsignedBytes)) {
            return err(codecError("FRAME", "response", "non-canonical encoding"))
        }
        return ok({ response, bytes: bytes.slice(), unsignedBytes, r: responseDigest(unsignedBytes) })
    })
}

export type ResponseBindingErrorCode = "TXID_MISMATCH" | "DIGEST_MISMATCH" | "SIGNER_MISMATCH" | "BAD_SIGNATURE"

export interface ResponseBindingError {
    readonly code: ResponseBindingErrorCode
    readonly message: string
}

export interface ResponseContext {
    /** The decoded (and sigI-verified) contract from Tx1. */
    readonly contract: ContractPlain
    /** txid1 in internal byte order. */
    readonly contractTxid: Uint8Array
}

/**
 * SPEC §6 step 5 binding checks: Response.contractTxid == txid1,
 * Response.D == H(Doc), signerPub by type, and VERIFY(signerPub,
 * T_COUNTER || txid1 || H(Doc) || H(sigI) || R, sigR) using the raw sigI bytes.
 */
export function verifyResponse(decoded: DecodedResponse, ctx: ResponseContext): Result<void, ResponseBindingError> {
    const resp = decoded.response
    if (!bytesEqual(resp.contractTxid, ctx.contractTxid))
        return err({ code: "TXID_MISMATCH", message: "contractTxid differs from txid1" })
    const d = docDigest(ctx.contract.docBytes)
    if (!bytesEqual(resp.d, d)) return err({ code: "DIGEST_MISMATCH", message: "D differs from H(Doc)" })
    const meta = ctx.contract.doc.meta
    const expected = resp.type === ResponseType.Cancel ? meta.issuerPub : meta.counterpartyPub
    if (!bytesEqual(resp.signerPub, expected))
        return err({ code: "SIGNER_MISMATCH", message: "signerPub does not match the response type" })
    // R is recomputed from the exact unsigned bytes rather than trusting decoded.r.
    const r = responseDigest(decoded.unsignedBytes)
    const pre = responseSigPreimage(ctx.contractTxid, d, ctx.contract.sigI, r)
    if (!verify(resp.signerPub, pre, resp.sigR)) return err({ code: "BAD_SIGNATURE", message: "sigR does not verify" })
    return ok(undefined)
}

export interface ResponseInput {
    readonly type: ResponseType
    /** Signer-declared UNIX seconds (display only). */
    readonly signedAt: number
    /** Counterparty fills (ACCEPT only; must be empty otherwise). */
    readonly fills: ReadonlyArray<Fill>
    /** 0..500 characters. */
    readonly reason: string
}

/**
 * Responder side: build, validate and sign a Response.
 * ACCEPT/DECLINE must be signed with the counterparty key, CANCEL with the issuer key.
 */
export function buildResponse(
    input: ResponseInput,
    ctx: ResponseContext,
    signerPriv: PrivateKey,
): CodecResult<DecodedResponse> {
    return guard(() => {
        if (ctx.contractTxid.length !== 32) return err(codecError("RANGE", "contractTxid", "must be 32 bytes"))
        const unsigned: Omit<Response, "sigR"> = {
            version: 1,
            type: input.type,
            contractTxid: ctx.contractTxid.slice(),
            d: docDigest(ctx.contract.docBytes),
            signedAt: input.signedAt,
            fills: input.fills,
            reason: input.reason,
            signerPub: publicKeyOf(signerPriv),
        }
        const v = validateResponseUnsigned(unsigned, ctx.contract.doc)
        if (!v.ok) return v
        const unsignedBytes = writeUnsigned(unsigned)
        const r = responseDigest(unsignedBytes)
        const sigR = sign(signerPriv, responseSigPreimage(ctx.contractTxid, unsigned.d, ctx.contract.sigI, r))
        const bytes = appendSig(unsignedBytes, sigR)
        if (bytes.length > LIMIT)
            return err(codecError("RANGE", "response", `Response exceeds LIMIT (${bytes.length} > ${LIMIT})`))
        return ok({ response: { ...unsigned, sigR }, bytes, unsignedBytes, r })
    })
}
