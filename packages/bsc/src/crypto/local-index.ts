// SPEC §8.5 encrypted on-device contract index: key derivation, storage key,
// and the sealed value format base64(iv12 || AEAD(L_enc, iv, aad="besign-idx-v1", UTF-8(JSON))).

import { asciiBytes, concatBytes, fromBase64, toBase64, toHex } from "../codec/bytes"
import { err, ok, type Result } from "../codec/result"
import { aeadDecrypt, aeadEncrypt } from "./aead"
import { hkdf, hmacSha256 } from "./hash"
import { randomBytes } from "./random"
import { T_LOCAL } from "./tags"

export const LOCAL_INDEX_KEY_PREFIX = "besign:idx:v1:"
export const LOCAL_INDEX_AAD = asciiBytes("besign-idx-v1")

export interface LocalIndexKeys {
    /** L_id = HKDF(priv32, salt=∅, info=T_LOCAL||"id"). */
    readonly lId: Uint8Array
    /** L_enc = HKDF(priv32, salt=∅, info=T_LOCAL||"enc"). */
    readonly lEnc: Uint8Array
    /** localStorage key "besign:idx:v1:" + hex(HMAC(L_id, "bucket"))[0:16]. */
    readonly storageKey: string
}

export function deriveLocalIndexKeys(priv32: Uint8Array): LocalIndexKeys {
    if (priv32.length !== 32) throw new RangeError("priv32 must be 32 bytes")
    const empty = new Uint8Array(0)
    const lId = hkdf(priv32, empty, concatBytes(T_LOCAL, asciiBytes("id")))
    const lEnc = hkdf(priv32, empty, concatBytes(T_LOCAL, asciiBytes("enc")))
    const storageKey = LOCAL_INDEX_KEY_PREFIX + toHex(hmacSha256(lId, asciiBytes("bucket"))).slice(0, 16)
    return { lId, lEnc, storageKey }
}

/** Seal a JSON-serialisable value (fresh iv per write). */
export async function sealLocalIndex(lEnc: Uint8Array, value: unknown): Promise<string> {
    // A wiped (zeroed) key would seal the index under a key everyone knows.
    if (lEnc.length > 0 && lEnc.every((b) => b === 0)) throw new RangeError("refusing to seal with an all-zero key")
    const json = JSON.stringify(value)
    if (json === undefined) throw new TypeError("value is not JSON-serialisable")
    const iv = randomBytes(12)
    const ct = await aeadEncrypt(lEnc, iv, LOCAL_INDEX_AAD, new TextEncoder().encode(json))
    return toBase64(concatBytes(iv, ct))
}

export type LocalIndexOpenError = "MALFORMED" | "AUTH_FAILED" | "BAD_JSON"

/** Open a sealed value. Failures are reported, never thrown (the caller treats them as an empty index and warns). */
export async function openLocalIndex(lEnc: Uint8Array, sealed: string): Promise<Result<unknown, LocalIndexOpenError>> {
    const raw = fromBase64(sealed)
    if (raw === null || raw.length < 12 + 16) return err("MALFORMED")
    const pt = await aeadDecrypt(lEnc, raw.subarray(0, 12), LOCAL_INDEX_AAD, raw.subarray(12))
    if (pt === null) return err("AUTH_FAILED")
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(pt)
        return ok(JSON.parse(text) as unknown)
    } catch {
        return err("BAD_JSON")
    }
}
