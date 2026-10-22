// SPEC §2 domain-separation tags (ASCII).

import { asciiBytes, toHex } from "../codec/bytes"

export const T_KEK = asciiBytes("besign/v1/kek")
export const T_WRAP = asciiBytes("BSGN-wrap")
export const T_RESP_KEY = asciiBytes("besign/v1/resp-key")
export const T_ISSUER = asciiBytes("besign/v1/issuer-sign")
export const T_COUNTER = asciiBytes("besign/v1/response-sign")
export const T_LOCAL = asciiBytes("besign/v1/local-index")

/** INV_MARK_I = "besign-v1-marker-issuer-" + hex(N). */
export function invMarkI(n: Uint8Array): string {
    if (n.length !== 16) throw new RangeError("N must be 16 bytes")
    return `besign-v1-marker-issuer-${toHex(n)}`
}

/** INV_MARK_C = "besign-v1-marker-counterparty-" + hex(N). */
export function invMarkC(n: Uint8Array): string {
    if (n.length !== 16) throw new RangeError("N must be 16 bytes")
    return `besign-v1-marker-counterparty-${toHex(n)}`
}
