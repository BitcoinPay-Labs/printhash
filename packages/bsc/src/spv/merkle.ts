// SPEC §7.3 step 1 — TSC Merkle proof shape and fold with the "*" rule.
//
// `merkleParent` is vendored and adapted from anchorchain
// `packages/merkle/src/index.ts` (hashNode / reconstructRoot):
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
// Changes from the original: the fold consumes TSC `nodes` (display hex with the
// "*" duplicate marker, valid only on left-hand positions) and validates the
// proof shape strictly.

import { concatBytes, reverseBytes, toHex, txidHexToInternal } from "../codec/bytes"
import { err, ok, type Result } from "../codec/result"
import { sha256d } from "../crypto/hash"

/** Maximum Merkle path depth accepted (the relay enforces the same bound). */
export const TSC_MAX_DEPTH = 64

/** One TSC proof as served by GET /v1/tx/{txid}/proof (SPEC §7.1). Hashes are display hex. */
export interface TscProof {
    readonly index: number
    /** Display-order txid (64 lower-case hex). */
    readonly txOrId: string
    /** Display-order block hash (64 lower-case hex). */
    readonly target: string
    /** Display-order sibling hashes or "*". */
    readonly nodes: ReadonlyArray<string>
}

const HEX64 = /^[0-9a-fA-F]{64}$/

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v)
}

/**
 * Validate the JSON shape of a TSC proof: index a safe non-negative integer,
 * txOrId/target 64-hex (normalised to lower case), nodes 64-hex or "*",
 * at most {@link TSC_MAX_DEPTH} levels. Null on any violation.
 */
export function parseTscProof(json: unknown): TscProof | null {
    if (!isRecord(json)) return null
    const { index, txOrId, target, nodes } = json
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return null
    if (typeof txOrId !== "string" || !HEX64.test(txOrId)) return null
    if (typeof target !== "string" || !HEX64.test(target)) return null
    if (!Array.isArray(nodes) || nodes.length > TSC_MAX_DEPTH) return null
    const out: string[] = []
    for (const n of nodes) {
        if (n === "*") out.push(n)
        else if (typeof n === "string" && HEX64.test(n)) out.push(n.toLowerCase())
        else return null
    }
    return { index, txOrId: txOrId.toLowerCase(), target: target.toLowerCase(), nodes: out }
}

/** Internal node: H2(left || right) over internal-order hashes. */
export function merkleParent(left: Uint8Array, right: Uint8Array): Uint8Array {
    return sha256d(concatBytes(left, right))
}

/** Bit i of a non-negative safe integer (arithmetic, no 32-bit truncation). */
function bitAt(index: number, i: number): number {
    return Math.floor(index / 2 ** i) % 2
}

export type TscFoldProblem = "TXID_MISMATCH" | "BAD_STAR" | "INDEX_OUT_OF_RANGE" | "BAD_PROOF"

/**
 * SPEC §7.3 step 1: leaf = reverse(txOrId) and it must equal the txid; at
 * level i, sibling = nodes[i] == "*" ? cur : reverse(nodes[i]) where "*" is
 * only valid when ((index >> i) & 1) == 0; cur = H2(bit == 0 ? cur||sib : sib||cur).
 * Additionally index < 2^depth (the path must consume every index bit).
 * Returns the Merkle root in internal byte order.
 */
export function foldTscProof(
    txidHex: string,
    proof: TscProof,
): Result<Uint8Array, { readonly code: TscFoldProblem; readonly message: string }> {
    const txid = txidHexToInternal(txidHex)
    const leaf = txidHexToInternal(proof.txOrId)
    if (txid === null || leaf === null)
        return err({ code: "BAD_PROOF", message: "txid / txOrId must be 64 hex characters" })
    if (proof.txOrId.toLowerCase() !== txidHex.toLowerCase())
        return err({ code: "TXID_MISMATCH", message: "proof txOrId differs from the txid" })
    if (proof.nodes.length > TSC_MAX_DEPTH) return err({ code: "BAD_PROOF", message: "proof is too deep" })
    if (!Number.isSafeInteger(proof.index) || proof.index < 0 || proof.index >= 2 ** proof.nodes.length)
        return err({ code: "INDEX_OUT_OF_RANGE", message: "index is inconsistent with the path depth" })
    let cur = leaf
    for (let i = 0; i < proof.nodes.length; i++) {
        const node = proof.nodes[i]!
        const bit = bitAt(proof.index, i)
        let sib: Uint8Array
        if (node === "*") {
            if (bit !== 0) return err({ code: "BAD_STAR", message: `"*" used on a right-hand node at level ${i}` })
            sib = cur
        } else {
            const s = txidHexToInternal(node)
            if (s === null) return err({ code: "BAD_PROOF", message: `node ${i} is not a hash` })
            sib = s
        }
        cur = bit === 0 ? merkleParent(cur, sib) : merkleParent(sib, cur)
    }
    return ok(cur)
}

/** Display hex of an internal-order Merkle root. */
export function merkleRootHex(rootInternal: Uint8Array): string {
    return toHex(reverseBytes(rootInternal))
}
