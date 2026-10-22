// SPEC §3.1 uv / sv.
//   uv = unsigned LEB128, 1..8 bytes, value 0..2^53-1, minimal encoding only.
//   sv = signed n in [-2^31, 2^31-1], zigzag z = n>=0 ? 2n : -2n-1, encoded as uv.
// Decoding is arithmetic (no 32-bit bitwise operations on the accumulated value).

import { ByteReader, ByteWriter } from "./bytes"
import { type CodecResult, codecError, DecodeFailure, err, ok } from "./result"

export const UV_MAX = Number.MAX_SAFE_INTEGER // 2^53 - 1
export const UV_MAX_BYTES = 8
export const SV_MIN = -2147483648 // -2^31
export const SV_MAX = 2147483647 // 2^31 - 1

export function isUv(n: unknown): n is number {
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0
}

export function isSv(n: unknown): n is number {
    return typeof n === "number" && Number.isInteger(n) && n >= SV_MIN && n <= SV_MAX
}

/** Encoded byte length of a uv. */
export function uvLength(n: number): number {
    if (!isUv(n)) throw new RangeError(`uv out of range: ${n}`)
    let len = 1
    let v = n
    while (v >= 128) {
        v = Math.floor(v / 128)
        len++
    }
    return len
}

export function writeUv(w: ByteWriter, n: number): void {
    if (!isUv(n)) throw new RangeError(`uv out of range: ${n}`)
    let v = n
    while (v >= 128) {
        w.u8((v % 128) + 128)
        v = Math.floor(v / 128)
    }
    w.u8(v)
}

export function encodeUv(n: number): Uint8Array {
    const w = new ByteWriter(8)
    writeUv(w, n)
    return w.toBytes()
}

export function zigzag(n: number): number {
    if (!isSv(n)) throw new RangeError(`sv out of range: ${n}`)
    return n >= 0 ? 2 * n : -2 * n - 1
}

export function unzigzag(z: number): number {
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2
}

export function writeSv(w: ByteWriter, n: number): void {
    writeUv(w, zigzag(n))
}

export function encodeSv(n: number): Uint8Array {
    return encodeUv(zigzag(n))
}

/** Read a strict uv; throws DecodeFailure('FRAME' | 'RANGE'). */
export function readUv(r: ByteReader, path = "uv"): number {
    let value = 0
    let mul = 1
    for (let i = 0; i < UV_MAX_BYTES; i++) {
        const b = r.u8(path)
        value += (b % 128) * mul
        if (b < 128) {
            if (i > 0 && b === 0) throw new DecodeFailure("FRAME", path, "non-minimal uv encoding")
            if (value > UV_MAX) throw new DecodeFailure("RANGE", path, "uv exceeds 2^53-1")
            return value
        }
        mul *= 128
    }
    throw new DecodeFailure("FRAME", path, "uv longer than 8 bytes")
}

/** Read a strict sv; throws DecodeFailure. */
export function readSv(r: ByteReader, path = "sv"): number {
    const z = readUv(r, path)
    if (z > 0xffffffff) throw new DecodeFailure("RANGE", path, "sv outside [-2^31, 2^31-1]")
    return unzigzag(z)
}

/** Decode a uv at `offset`; returns the value and the number of bytes consumed. */
export function decodeUv(bytes: Uint8Array, offset = 0): CodecResult<{ value: number; length: number }> {
    try {
        const r = new ByteReader(bytes, offset)
        const value = readUv(r)
        return ok({ value, length: r.offset - offset })
    } catch (e) {
        if (e instanceof DecodeFailure) return err(e.error)
        return err(codecError("FRAME", "uv", "decode error"))
    }
}

/** Decode an sv at `offset`; returns the value and the number of bytes consumed. */
export function decodeSv(bytes: Uint8Array, offset = 0): CodecResult<{ value: number; length: number }> {
    try {
        const r = new ByteReader(bytes, offset)
        const value = readSv(r)
        return ok({ value, length: r.offset - offset })
    } catch (e) {
        if (e instanceof DecodeFailure) return err(e.error)
        return err(codecError("FRAME", "sv", "decode error"))
    }
}
