// SPEC §9.3 `.bsc` container (structural part).
//
//   "BSCX" || u8 1
//    || bytes(32) txid1 (internal) || bytes(32) txid2 (internal, 0^32 if no response) || bytes(32) K
//    || uv len || ContractPlain || uv len || Response (empty if none)
//    || uv len || rawTx1 || uv len || rawTx2 (empty if none)
//
// Cryptographic cross-checks (Payload_C / Payload_R decryption under K and
// byte comparison, signature verification) are in envelope.ts `openBscFile`.

import { sha256d } from "../crypto/hash"
import type { ContractPlain } from "../model"
import { asciiBytes, ByteReader, ByteWriter, bytesEqual, isAllZero } from "./bytes"
import { decodeContractPlain } from "./contract"
import { BSC_VERSION } from "./limits"
import { type DecodedResponse, decodeResponse } from "./response"
import { type CodecResult, DecodeFailure, guard, ok } from "./result"
import { readUv, writeUv } from "./varint"

export const BSC_MAGIC = asciiBytes("BSCX")

export interface BscFileInput {
    /** txid1, internal byte order. */
    readonly txid1: Uint8Array
    /** txid2, internal byte order; null when there is no response. */
    readonly txid2: Uint8Array | null
    /** Contract content key K (32 bytes). */
    readonly k: Uint8Array
    readonly contractPlainBytes: Uint8Array
    /** Encoded Response; null when there is no response. */
    readonly responseBytes: Uint8Array | null
    readonly rawTx1: Uint8Array
    /** null when there is no response. */
    readonly rawTx2: Uint8Array | null
}

export interface BscFile extends BscFileInput {
    readonly contract: ContractPlain
    readonly response: DecodedResponse | null
}

function writeBsc(input: BscFileInput): Uint8Array {
    const w = new ByteWriter(input.contractPlainBytes.length + input.rawTx1.length + 4096)
    w.bytes(BSC_MAGIC)
    w.u8(BSC_VERSION)
    w.bytes(input.txid1)
    w.bytes(input.txid2 ?? new Uint8Array(32))
    w.bytes(input.k)
    writeUv(w, input.contractPlainBytes.length)
    w.bytes(input.contractPlainBytes)
    const resp = input.responseBytes ?? new Uint8Array(0)
    writeUv(w, resp.length)
    w.bytes(resp)
    writeUv(w, input.rawTx1.length)
    w.bytes(input.rawTx1)
    const raw2 = input.rawTx2 ?? new Uint8Array(0)
    writeUv(w, raw2.length)
    w.bytes(raw2)
    return w.toBytes()
}

/**
 * Structural strict decode of a .bsc file: magic/version, exact lengths, no
 * trailing bytes, txid2 = 0 ⇔ Response empty ⇔ rawTx2 empty, strict
 * ContractPlain / Response decoding (§3.13), and txid(rawTx) == txid
 * (internal order = H2(rawTx)). Never throws.
 */
export function decodeBscFile(bytes: Uint8Array): CodecResult<BscFile> {
    return guard(() => {
        const r = new ByteReader(bytes)
        const magic = r.bytes(4, "bsc.magic")
        if (!bytesEqual(magic, BSC_MAGIC)) throw new DecodeFailure("FRAME", "bsc.magic", "not a .bsc file")
        const version = r.u8("bsc.version")
        if (version !== BSC_VERSION) throw new DecodeFailure("FRAME", "bsc.version", "unsupported .bsc version")
        const txid1 = r.bytes(32, "bsc.txid1")
        const txid2raw = r.bytes(32, "bsc.txid2")
        const k = r.bytes(32, "bsc.k")
        const contractPlainBytes = r.bytes(readUv(r, "bsc.contract.len"), "bsc.contract")
        const responseBytes = r.bytes(readUv(r, "bsc.response.len"), "bsc.response")
        const rawTx1 = r.bytes(readUv(r, "bsc.rawTx1.len"), "bsc.rawTx1")
        const rawTx2 = r.bytes(readUv(r, "bsc.rawTx2.len"), "bsc.rawTx2")
        r.expectEnd("bsc")

        const noTx2 = isAllZero(txid2raw)
        if (noTx2 !== (responseBytes.length === 0) || noTx2 !== (rawTx2.length === 0)) {
            throw new DecodeFailure("FRAME", "bsc", "txid2 = 0 ⇔ Response empty ⇔ rawTx2 empty")
        }
        if (rawTx1.length === 0) throw new DecodeFailure("FRAME", "bsc.rawTx1", "rawTx1 must not be empty")
        if (!bytesEqual(sha256d(rawTx1), txid1)) throw new DecodeFailure("FRAME", "bsc.rawTx1", "txid(rawTx1) != txid1")
        if (!noTx2 && !bytesEqual(sha256d(rawTx2), txid2raw))
            throw new DecodeFailure("FRAME", "bsc.rawTx2", "txid(rawTx2) != txid2")

        const contract = decodeContractPlain(contractPlainBytes)
        if (!contract.ok) return contract
        let response: DecodedResponse | null = null
        if (!noTx2) {
            const dr = decodeResponse(responseBytes, contract.value.doc)
            if (!dr.ok) return dr
            response = dr.value
        }
        return ok({
            txid1,
            txid2: noTx2 ? null : txid2raw,
            k,
            contractPlainBytes,
            responseBytes: noTx2 ? null : responseBytes,
            rawTx1,
            rawTx2: noTx2 ? null : rawTx2,
            contract: contract.value,
            response,
        })
    })
}

/**
 * Encode a .bsc file. The result is re-decoded with {@link decodeBscFile} so an
 * inconsistent input (bad lengths, txid mismatch, invalid contract/response,
 * response without tx2…) is rejected rather than written.
 */
export function encodeBscFile(input: BscFileInput): CodecResult<Uint8Array> {
    return guard(() => {
        if (input.txid1.length !== 32) throw new DecodeFailure("RANGE", "txid1", "must be 32 bytes")
        if (input.txid2 !== null && (input.txid2.length !== 32 || isAllZero(input.txid2))) {
            throw new DecodeFailure("RANGE", "txid2", "must be 32 non-zero bytes or null")
        }
        if (input.k.length !== 32) throw new DecodeFailure("RANGE", "k", "must be 32 bytes")
        const bytes = writeBsc(input)
        const back = decodeBscFile(bytes)
        if (!back.ok) return back
        return ok(bytes)
    })
}
