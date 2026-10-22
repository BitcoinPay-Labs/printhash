// SPEC §7.3 step 2 — the 80-byte block header, compact targets and the
// build-time proof-of-work limit.
//
// Portions of this file (header layout, parse/serialise, targetFromBits) are
// vendored and adapted from anchorchain `packages/bsv/src/header.ts`:
//
//   MIT License — Copyright (c) 2026 prof-faustus
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy
//   of this software and associated documentation files (the "Software"), to deal
//   in the Software without restriction, including without limitation the rights
//   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//   copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all
//   copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
//   SOFTWARE.
//
// Changes from the original: hashes are plain Uint8Array (internal byte order),
// parsing returns null instead of a Result, and the compact-target canonicality
// check, the injected powLimit and the combined PoW check required by SPEC §7.3
// were added (anchorchain's HeaderChain only checks each header's own bits).

import { reverseBytes, toHex } from "../codec/bytes"
import { sha256d } from "../crypto/hash"

export const BLOCK_HEADER_BYTES = 80

export interface BlockHeader {
    readonly version: number
    /** Previous block hash, internal byte order (32 bytes). */
    readonly prevHash: Uint8Array
    /** Merkle root, internal byte order (32 bytes). */
    readonly merkleRoot: Uint8Array
    readonly time: number
    readonly bits: number
    readonly nonce: number
}

function readU32LE(b: Uint8Array, off: number): number {
    return (b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16) | (b[off + 3]! << 24)) >>> 0
}

function writeU32LE(v: number, into: Uint8Array, off: number): void {
    into[off] = v & 0xff
    into[off + 1] = (v >>> 8) & 0xff
    into[off + 2] = (v >>> 16) & 0xff
    into[off + 3] = (v >>> 24) & 0xff
}

/** Parse an 80-byte header; null for any other length. */
export function parseBlockHeader(raw: Uint8Array): BlockHeader | null {
    if (raw.length !== BLOCK_HEADER_BYTES) return null
    return {
        version: readU32LE(raw, 0),
        prevHash: raw.slice(4, 36),
        merkleRoot: raw.slice(36, 68),
        time: readU32LE(raw, 68),
        bits: readU32LE(raw, 72),
        nonce: readU32LE(raw, 76),
    }
}

export function serializeBlockHeader(h: BlockHeader): Uint8Array {
    if (h.prevHash.length !== 32 || h.merkleRoot.length !== 32) throw new RangeError("header hashes must be 32 bytes")
    const out = new Uint8Array(BLOCK_HEADER_BYTES)
    writeU32LE(h.version >>> 0, out, 0)
    out.set(h.prevHash, 4)
    out.set(h.merkleRoot, 36)
    writeU32LE(h.time >>> 0, out, 68)
    writeU32LE(h.bits >>> 0, out, 72)
    writeU32LE(h.nonce >>> 0, out, 76)
    return out
}

/** Block hash in internal byte order: H2(raw). */
export function blockHashInternal(raw: Uint8Array): Uint8Array {
    return sha256d(raw)
}

/** Block hash as display hex: reverse(H2(raw)). */
export function blockHashHex(raw: Uint8Array): string {
    return toHex(reverseBytes(sha256d(raw)))
}

/**
 * Expand a compact target (Bitcoin `SetCompact` without sign/overflow flags):
 * mantissa = bits & 0x007fffff, exponent = bits >>> 24.
 */
export function targetFromBits(bits: number): bigint {
    const exponent = bits >>> 24
    const mantissa = BigInt(bits & 0x007fffff)
    if (exponent <= 3) return mantissa >> (8n * BigInt(3 - exponent))
    return mantissa << (8n * BigInt(exponent - 3))
}

/** SPEC §7.3: bits is canonical iff the mantissa is non-zero and the sign bit (0x00800000) is clear. */
export function isCanonicalBits(bits: number): boolean {
    if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff) return false
    return (bits & 0x007fffff) !== 0 && (bits & 0x00800000) === 0
}

/** Network selected at build time (`NEXT_PUBLIC_BESIGN_NETWORK`). Never taken from the relay. */
export type BesignNetwork = "test" | "mock"

/** Compact powLimit per network (SPEC §7.3): test → 0x1d00ffff, mock → 0x207fffff (regtest). */
export const POW_LIMIT_BITS: Readonly<Record<BesignNetwork, number>> = Object.freeze({
    test: 0x1d00ffff,
    mock: 0x207fffff,
})

export function isBesignNetwork(v: unknown): v is BesignNetwork {
    return v === "test" || v === "mock"
}

/** powLimit as an integer target for the given build-time network. */
export function powLimitTarget(network: BesignNetwork): bigint {
    return targetFromBits(POW_LIMIT_BITS[network])
}

/** Block hash as a big-endian integer (display order). */
export function blockHashValue(raw: Uint8Array): bigint {
    return BigInt("0x" + blockHashHex(raw))
}

export type HeaderPowProblem = "BAD_LENGTH" | "BAD_BITS" | "ABOVE_POW_LIMIT" | "INSUFFICIENT_POW"

/**
 * SPEC §7.3 step 2 proof-of-work checks for one raw header: bits canonical,
 * target(bits) ≤ powLimit(network), hash ≤ target(bits). Returns null when all hold.
 */
export function checkHeaderPow(raw: Uint8Array, network: BesignNetwork): HeaderPowProblem | null {
    const h = parseBlockHeader(raw)
    if (h === null) return "BAD_LENGTH"
    if (!isCanonicalBits(h.bits)) return "BAD_BITS"
    const target = targetFromBits(h.bits)
    if (target > powLimitTarget(network)) return "ABOVE_POW_LIMIT"
    if (blockHashValue(raw) > target) return "INSUFFICIENT_POW"
    return null
}
