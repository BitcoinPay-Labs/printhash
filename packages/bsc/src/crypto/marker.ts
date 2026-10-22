// SPEC §5.1 marker keys (BRC-42) and the Tx1 vout1 1-of-2 marker locking script.

import type { PrivateKey } from "@bsv/sdk"
import { bytesEqual, compareBytes } from "../codec/bytes"
import { Party, type PubKey33 } from "../model"
import { publicKeyFromBytes, publicKeyOf, publicKeyToBytes } from "./keys"
import { invMarkC, invMarkI } from "./tags"

export interface MarkerKeys {
    /** markI_pub (33 bytes). */
    readonly markIPub: PubKey33
    /** markC_pub (33 bytes). */
    readonly markCPub: PubKey33
    /**
     * The caller's own marker private key: markI_priv when role = Issuer
     * (used for CANCEL), markC_priv when role = Counterparty (ACCEPT/DECLINE).
     */
    readonly ownMarkPriv: PrivateKey
}

/**
 * Derive both marker public keys and the caller's own marker private key.
 *
 *   markI_priv = issuerPriv.deriveChild(counterpartyPub, INV_MARK_I)
 *   markI_pub  = issuerPub.deriveChild(counterpartyPriv, INV_MARK_I)        (counterparty side)
 *   markC_priv = counterpartyPriv.deriveChild(issuerPub, INV_MARK_C)
 *   markC_pub  = counterpartyPub.deriveChild(issuerPriv, INV_MARK_C)        (issuer side)
 *
 * @param role      the caller's role
 * @param ownPriv   the caller's private key
 * @param otherPub  the other party's compressed public key
 * @param n         the 16-byte N from Payload_C
 */
export function deriveMarkerKeys(role: Party, ownPriv: PrivateKey, otherPub: PubKey33, n: Uint8Array): MarkerKeys {
    const other = publicKeyFromBytes(otherPub)
    if (other === null) throw new RangeError("deriveMarkerKeys: invalid public key")
    const invI = invMarkI(n)
    const invC = invMarkC(n)
    if (role === Party.Issuer) {
        const markIPriv = ownPriv.deriveChild(other, invI)
        const markCPub = publicKeyToBytes(other.deriveChild(ownPriv, invC))
        return { markIPub: publicKeyOf(markIPriv), markCPub, ownMarkPriv: markIPriv }
    }
    const markCPriv = ownPriv.deriveChild(other, invC)
    const markIPub = publicKeyToBytes(other.deriveChild(ownPriv, invI))
    return { markIPub, markCPub: publicKeyOf(markCPriv), ownMarkPriv: markCPriv }
}

const OP_1 = 0x51
const OP_2 = 0x52
const OP_CHECKMULTISIG = 0xae
const PUSH33 = 0x21

/** Length of the marker locking script: OP_1 <33> <33> OP_2 OP_CHECKMULTISIG. */
export const MARKER_SCRIPT_LENGTH = 71

/**
 * `OP_1 <m1> <m2> OP_2 OP_CHECKMULTISIG` with {m1, m2} sorted ascending by bytes.
 * Throws if either key is not a valid compressed point or both are equal.
 */
export function markerLockingScript(a: PubKey33, b: PubKey33): Uint8Array {
    if (publicKeyFromBytes(a) === null || publicKeyFromBytes(b) === null)
        throw new RangeError("marker keys must be valid compressed points")
    const c = compareBytes(a, b)
    if (c === 0) throw new RangeError("marker keys must differ")
    const [m1, m2] = c < 0 ? [a, b] : [b, a]
    const out = new Uint8Array(MARKER_SCRIPT_LENGTH)
    out[0] = OP_1
    out[1] = PUSH33
    out.set(m1, 2)
    out[35] = PUSH33
    out.set(m2, 36)
    out[69] = OP_2
    out[70] = OP_CHECKMULTISIG
    return out
}

/**
 * Strictly parse a marker locking script (SPEC §6 step 1 / §7.2): exact byte
 * layout, keys ascending, distinct, valid compressed points. Null otherwise.
 */
export function parseMarkerLockingScript(script: Uint8Array): { readonly m1: PubKey33; readonly m2: PubKey33 } | null {
    if (script.length !== MARKER_SCRIPT_LENGTH) return null
    if (
        script[0] !== OP_1 ||
        script[1] !== PUSH33 ||
        script[35] !== PUSH33 ||
        script[69] !== OP_2 ||
        script[70] !== OP_CHECKMULTISIG
    )
        return null
    const m1 = script.slice(2, 35)
    const m2 = script.slice(36, 69)
    if (compareBytes(m1, m2) >= 0) return null
    if (publicKeyFromBytes(m1) === null || publicKeyFromBytes(m2) === null) return null
    return { m1, m2 }
}

/** True iff the script is the marker script for exactly {markIPub, markCPub}. */
export function markerScriptMatches(script: Uint8Array, markIPub: PubKey33, markCPub: PubKey33): boolean {
    const parsed = parseMarkerLockingScript(script)
    if (parsed === null) return false
    const [lo, hi] = compareBytes(markIPub, markCPub) < 0 ? [markIPub, markCPub] : [markCPub, markIPub]
    return bytesEqual(parsed.m1, lo) && bytesEqual(parsed.m2, hi)
}
