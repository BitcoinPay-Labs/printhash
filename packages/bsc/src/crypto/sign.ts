// SPEC §2 SIGN / VERIFY: secp256k1 ECDSA over z = H(pre), RFC 6979, low-S, DER.

import { type PrivateKey, PublicKey, Signature } from "@bsv/sdk"
import { bytesEqual } from "../codec/bytes"
import type { PubKey33 } from "../model"
import { bytesToBigInt, publicKeyFromBytes, SECP256K1_N } from "./keys"

const HALF_N = SECP256K1_N >> 1n // floor(n/2); s ≤ n/2 ⇔ s ≤ floor(n/2) since n is odd

/**
 * Structural strict-DER check (BIP 66 shape without a sighash byte): one
 * SEQUENCE of two minimal, non-negative INTEGERs, no trailing bytes, total
 * length 8..72. Used by the decoders (SPEC §3.13 rule 1 "sigI/sigR は単一の DER").
 */
export function isStrictDerSignature(sig: Uint8Array): boolean {
    const len = sig.length
    if (len < 8 || len > 72) return false
    if (sig[0] !== 0x30) return false
    if (sig[1] !== len - 2) return false
    if (sig[2] !== 0x02) return false
    const rlen = sig[3]!
    if (rlen === 0 || 5 + rlen >= len) return false
    if (sig[4 + rlen] !== 0x02) return false
    const slen = sig[5 + rlen]!
    if (slen === 0 || rlen + slen + 6 !== len) return false
    // r: non-negative, minimal.
    if ((sig[4]! & 0x80) !== 0) return false
    if (rlen > 1 && sig[4] === 0x00 && (sig[5]! & 0x80) === 0) return false
    // s: non-negative, minimal.
    const s0 = 6 + rlen
    if ((sig[s0]! & 0x80) !== 0) return false
    if (slen > 1 && sig[s0] === 0x00 && (sig[s0 + 1]! & 0x80) === 0) return false
    return true
}

/** SIGN(priv, pre) → DER bytes (low-S, RFC 6979; @bsv/sdk hashes `pre` with SHA-256 once). */
export function sign(priv: PrivateKey, pre: Uint8Array): Uint8Array {
    const sig = priv.sign(Array.from(pre), undefined, true)
    const der = Uint8Array.from(sig.toDER() as number[])
    // Defensive: our own output must satisfy our own VERIFY rules.
    const s = bytesToBigInt(Uint8Array.from(sig.s.toArray("be", 32)))
    if (s > HALF_N || !isStrictDerSignature(der)) throw new Error("SIGN produced a non-canonical signature")
    return der
}

/**
 * VERIFY(pub, pre, sig) per SPEC §2:
 *   (a) Signature.fromDER(sig) succeeds and toDER() is byte-identical to sig,
 *   (b) 1 ≤ r ≤ n−1 and 1 ≤ s ≤ n/2 (high-S rejected, not normalised),
 *   (c) ECDSA verification with z = H(pre).
 * Never throws.
 */
export function verify(pub: PublicKey | PubKey33, pre: Uint8Array, sig: Uint8Array): boolean {
    try {
        if (!isStrictDerSignature(sig)) return false
        const key = pub instanceof PublicKey ? pub : publicKeyFromBytes(pub)
        if (key === null) return false
        const parsed = Signature.fromDER(Array.from(sig))
        const reDer = Uint8Array.from(parsed.toDER() as number[])
        if (!bytesEqual(reDer, sig)) return false
        const r = BigInt("0x" + parsed.r.toString(16))
        const s = BigInt("0x" + parsed.s.toString(16))
        if (r < 1n || r >= SECP256K1_N) return false
        if (s < 1n || s > HALF_N) return false
        return key.verify(Array.from(pre), parsed)
    } catch {
        return false
    }
}
