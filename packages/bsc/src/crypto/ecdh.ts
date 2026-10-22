// SPEC §2 ECDH(a, B): x coordinate of a·B, left-padded to exactly 32 bytes (BE).

import { type PrivateKey, PublicKey } from "@bsv/sdk"
import type { PubKey33 } from "../model"
import { publicKeyFromBytes } from "./keys"

/**
 * ECDH shared x coordinate, always 32 bytes. Throws if `pub` is not a valid
 * point (callers handling untrusted keys should validate first or catch).
 */
export function ecdh(priv: PrivateKey, pub: PublicKey | PubKey33): Uint8Array {
    const point = pub instanceof PublicKey ? pub : publicKeyFromBytes(pub)
    if (point === null) throw new RangeError("ECDH: invalid public key")
    const shared = priv.deriveSharedSecret(point)
    if (shared.isInfinity()) throw new RangeError("ECDH: point at infinity")
    // toArray('be', 32): the argument-less form returns 31 bytes ~1/256 of the time.
    return Uint8Array.from(shared.getX().toArray("be", 32))
}
