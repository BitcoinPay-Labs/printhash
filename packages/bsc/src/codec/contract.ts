// SPEC §3.10 ContractPlain := uv len(Doc) || Doc || uv len(sigI) || sigI
//   D = H(Doc), sigI = SIGN(issuerPriv, T_ISSUER || D)

import type { PrivateKey } from "@bsv/sdk"
import { sha256 } from "../crypto/hash"
import { publicKeyOf } from "../crypto/keys"
import { isStrictDerSignature, sign, verify } from "../crypto/sign"
import { T_ISSUER } from "../crypto/tags"
import type { ContractPlain, Doc } from "../model"
import { ByteReader, ByteWriter, bytesEqual, concatBytes } from "./bytes"
import { decodeDoc, encodeDoc } from "./doc"
import { LIMIT } from "./limits"
import { type CodecResult, codecError, DecodeFailure, err, guard, ok } from "./result"
import { readUv, writeUv } from "./varint"

/** D = H(Doc bytes). */
export function docDigest(docBytes: Uint8Array): Uint8Array {
    return sha256(docBytes)
}

/** SIGN/VERIFY pre-image for sigI: T_ISSUER || H(Doc). */
export function issuerSigPreimage(docBytes: Uint8Array): Uint8Array {
    return concatBytes(T_ISSUER, docDigest(docBytes))
}

function writeContractPlain(docBytes: Uint8Array, sigI: Uint8Array): Uint8Array {
    const w = new ByteWriter(docBytes.length + sigI.length + 16)
    writeUv(w, docBytes.length)
    w.bytes(docBytes)
    writeUv(w, sigI.length)
    w.bytes(sigI)
    return w.toBytes()
}

/**
 * Encode a ContractPlain. `contract.docBytes` must be the canonical encoding
 * of `contract.doc` and `sigI` a strict DER signature (the signature itself is
 * checked by {@link verifyContractPlain}).
 */
export function encodeContractPlain(contract: ContractPlain): CodecResult<Uint8Array> {
    return guard(() => {
        const enc = encodeDoc(contract.doc)
        if (!enc.ok) return enc
        if (!bytesEqual(enc.value, contract.docBytes))
            return err(codecError("FRAME", "docBytes", "docBytes is not the encoding of doc"))
        if (!isStrictDerSignature(contract.sigI))
            return err(codecError("FRAME", "sigI", "sigI must be a single strict DER signature"))
        return ok(writeContractPlain(contract.docBytes, contract.sigI))
    })
}

/** Strictly decode a ContractPlain (SPEC §3.10, §3.13). Never throws. Does not verify sigI. */
export function decodeContractPlain(bytes: Uint8Array): CodecResult<ContractPlain> {
    return guard(() => {
        const r = new ByteReader(bytes)
        const docLen = readUv(r, "contract.docLen")
        const docBytes = r.bytes(docLen, "contract.doc")
        const sigLen = readUv(r, "contract.sigLen")
        const sigI = r.bytes(sigLen, "contract.sigI")
        r.expectEnd("contract")
        if (!isStrictDerSignature(sigI))
            throw new DecodeFailure("FRAME", "contract.sigI", "sigI must be a single strict DER signature")
        const doc = decodeDoc(docBytes)
        if (!doc.ok) return doc
        return ok({ doc: doc.value, docBytes, sigI })
    })
}

/** VERIFY(META.issuerPub, T_ISSUER || D, sigI). */
export function verifyContractPlain(contract: ContractPlain): boolean {
    return verify(contract.doc.meta.issuerPub, issuerSigPreimage(contract.docBytes), contract.sigI)
}

export interface BuiltContract {
    readonly contract: ContractPlain
    /** Encoded ContractPlain (≤ LIMIT). */
    readonly bytes: Uint8Array
}

/**
 * Issuer side: validate + encode the Doc, sign it, and encode the
 * ContractPlain. Rejects when `issuerPriv` does not match META.issuerPub or the
 * result exceeds LIMIT.
 */
export function buildContractPlain(doc: Doc, issuerPriv: PrivateKey): CodecResult<BuiltContract> {
    return guard(() => {
        const enc = encodeDoc(doc)
        if (!enc.ok) return enc
        if (!bytesEqual(publicKeyOf(issuerPriv), doc.meta.issuerPub)) {
            return err(codecError("RANGE", "meta.issuerPub", "issuer private key does not match META.issuerPub"))
        }
        const docBytes = enc.value
        const sigI = sign(issuerPriv, issuerSigPreimage(docBytes))
        const bytes = writeContractPlain(docBytes, sigI)
        if (bytes.length > LIMIT)
            return err(codecError("RANGE", "contract", `ContractPlain exceeds LIMIT (${bytes.length} > ${LIMIT})`))
        return ok({ contract: { doc, docBytes, sigI }, bytes })
    })
}
