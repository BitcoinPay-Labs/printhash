// SPEC §2 AEAD: standard AES-256-GCM, 12-byte IV, 128-bit tag appended to the
// ciphertext. WebCrypto only (crypto.subtle); @bsv/sdk AESGCM/SymmetricKey are not used.

import { bufferSource } from "./hash"

export const AEAD_KEY_BYTES = 32
export const AEAD_IV_BYTES = 12
export const AEAD_TAG_BYTES = 16

async function importAesKey(key: Uint8Array, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    if (key.length !== AEAD_KEY_BYTES) throw new RangeError("AEAD key must be 32 bytes")
    return globalThis.crypto.subtle.importKey("raw", bufferSource(key), { name: "AES-GCM" }, false, [usage])
}

/** AEAD(k, iv, aad, pt) → ct || tag. */
export async function aeadEncrypt(
    key: Uint8Array,
    iv: Uint8Array,
    aad: Uint8Array,
    pt: Uint8Array,
): Promise<Uint8Array> {
    if (iv.length !== AEAD_IV_BYTES) throw new RangeError("AEAD iv must be 12 bytes")
    const k = await importAesKey(key, "encrypt")
    const ct = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: bufferSource(iv), additionalData: bufferSource(aad), tagLength: 128 },
        k,
        bufferSource(pt),
    )
    return new Uint8Array(ct)
}

/**
 * Authenticated decryption. Returns null when authentication fails
 * (WebCrypto OperationError) or the ciphertext is shorter than the tag.
 * Other errors (wrong key/iv length, missing WebCrypto) are programming or
 * environment errors and are thrown.
 */
export async function aeadDecrypt(
    key: Uint8Array,
    iv: Uint8Array,
    aad: Uint8Array,
    ct: Uint8Array,
): Promise<Uint8Array | null> {
    if (iv.length !== AEAD_IV_BYTES) throw new RangeError("AEAD iv must be 12 bytes")
    const k = await importAesKey(key, "decrypt")
    if (ct.length < AEAD_TAG_BYTES) return null
    try {
        const pt = await globalThis.crypto.subtle.decrypt(
            { name: "AES-GCM", iv: bufferSource(iv), additionalData: bufferSource(aad), tagLength: 128 },
            k,
            bufferSource(ct),
        )
        return new Uint8Array(pt)
    } catch (e) {
        if (isOperationError(e)) return null
        throw e
    }
}

function isOperationError(e: unknown): boolean {
    return typeof e === "object" && e !== null && (e as { name?: unknown }).name === "OperationError"
}
