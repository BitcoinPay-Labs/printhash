// SPEC §2: H = SHA-256, H2 = SHA-256d, HMAC = HMAC-SHA256, HKDF = RFC 5869 (HMAC-SHA256).
// Synchronous implementations use @bsv/sdk's Hash module (explicitly allowed by
// SPEC §2 for HMAC); outputs are byte-identical to WebCrypto (tested).

import { Hash } from "@bsv/sdk"

/** H(x) = SHA-256(x). */
export function sha256(data: Uint8Array): Uint8Array {
    return Uint8Array.from(Hash.sha256(data))
}

/** H2(x) = SHA-256(SHA-256(x)). */
export function sha256d(data: Uint8Array): Uint8Array {
    return Uint8Array.from(Hash.sha256(Uint8Array.from(Hash.sha256(data))))
}

/** HMAC-SHA256(key, msg). */
export function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
    return Uint8Array.from(Hash.sha256hmac(key, msg))
}

/** RFC 5869 HKDF-Extract. An empty salt is equivalent to HashLen zero bytes. */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Uint8Array {
    return hmacSha256(salt.length === 0 ? new Uint8Array(32) : salt, ikm)
}

/** RFC 5869 HKDF-Expand (L ≤ 255·32). */
export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 1 || length > 255 * 32) throw new RangeError("HKDF length out of range")
    const out = new Uint8Array(length)
    let t: Uint8Array = new Uint8Array(0)
    let off = 0
    for (let i = 1; off < length; i++) {
        const input = new Uint8Array(t.length + info.length + 1)
        input.set(t, 0)
        input.set(info, t.length)
        input[input.length - 1] = i
        t = hmacSha256(prk, input)
        const take = Math.min(t.length, length - off)
        out.set(t.subarray(0, take), off)
        off += take
    }
    return out
}

/** HKDF(ikm, salt, info) — SPEC §2 output is 32 bytes; `length` exists for RFC test vectors. */
export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length = 32): Uint8Array {
    return hkdfExpand(hkdfExtract(salt, ikm), info, length)
}

/** WebCrypto HKDF (`deriveBits`), byte-identical to {@link hkdf}. */
export async function hkdfWebCrypto(
    ikm: Uint8Array,
    salt: Uint8Array,
    info: Uint8Array,
    length = 32,
): Promise<Uint8Array> {
    const subtle = globalThis.crypto.subtle
    const key = await subtle.importKey("raw", bufferSource(ikm), "HKDF", false, ["deriveBits"])
    const bits = await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: bufferSource(salt), info: bufferSource(info) },
        key,
        length * 8,
    )
    return new Uint8Array(bits)
}

/** WebCrypto SHA-256, byte-identical to {@link sha256}. */
export async function sha256WebCrypto(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bufferSource(data)))
}

/** TypeScript 5.7 以降の Uint8Array<ArrayBufferLike> を WebCrypto の BufferSource として渡す */
export function bufferSource(x: Uint8Array): Uint8Array<ArrayBuffer> {
    return x as Uint8Array<ArrayBuffer>
}
