// SPEC §1.1–§1.3: private-key generation/parsing, testnet WIF, counterparty
// public-key parsing, fingerprints. @bsv/sdk is used for secp256k1 only and
// its permissive defaults (fromWif without version check, mod-n reduction,
// mainnet prefixes) are never relied upon.

import { PrivateKey, PublicKey } from "@bsv/sdk"
import { bytesEqual, toHex } from "../codec/bytes"
import { err, ok, type Result } from "../codec/result"
import type { PubKey33 } from "../model"
import { base58CheckDecode } from "./base58"
import { sha256 } from "./hash"

/** secp256k1 group order n. */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
/** secp256k1 field prime p. */
export const SECP256K1_P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn

export const WIF_VERSION_TESTNET = 0xef
export const WIF_VERSION_MAINNET = 0x80

export function bytesToBigInt(b: Uint8Array): bigint {
    let n = 0n
    for (const x of b) n = (n << 8n) | BigInt(x)
    return n
}

/** 1 ≤ d ≤ n−1 for a 32-byte big-endian scalar (no mod-n reduction). */
export function isValidPrivateScalar(b32: Uint8Array): boolean {
    if (b32.length !== 32) return false
    const d = bytesToBigInt(b32)
    return d >= 1n && d < SECP256K1_N
}

/**
 * Build a PrivateKey from 32 big-endian bytes, rejecting 0 and ≥ n (SPEC §1.2:
 * `new PrivateKey(bytes32, 16, 'be', 'error')` plus a separate d ≠ 0 check).
 */
export function privateKeyFromBytes(b32: Uint8Array): PrivateKey | null {
    if (!isValidPrivateScalar(b32)) return null
    let priv: PrivateKey
    try {
        priv = new PrivateKey(Array.from(b32), 16, "be", "error")
    } catch {
        return null
    }
    if (priv.isZero()) return null
    return priv
}

/** 32-byte big-endian encoding of a private key. */
export function privateKeyToBytes(priv: PrivateKey): Uint8Array {
    return Uint8Array.from(priv.toArray("be", 32))
}

/** Compressed 33-byte public key bytes. */
export function publicKeyToBytes(pub: PublicKey): PubKey33 {
    return Uint8Array.from(pub.encode(true) as number[])
}

/** Compressed public key of a private key. */
export function publicKeyOf(priv: PrivateKey): PubKey33 {
    return publicKeyToBytes(priv.toPublicKey())
}

/**
 * Strictly parse a 33-byte compressed public key: prefix 02/03, x < p, point on
 * the curve; re-encoding must reproduce the input. Returns null otherwise.
 */
export function publicKeyFromBytes(b: Uint8Array): PublicKey | null {
    if (b.length !== 33 || (b[0] !== 0x02 && b[0] !== 0x03)) return null
    try {
        const pub = PublicKey.fromString(toHex(b))
        if (!pub.validate()) return null
        return bytesEqual(publicKeyToBytes(pub), b) ? pub : null
    } catch {
        return null
    }
}

export function isValidCompressedPubKey(b: unknown): b is PubKey33 {
    return b instanceof Uint8Array && publicKeyFromBytes(b) !== null
}

// ---------------------------------------------------------------------------
// SPEC §1.2 login input.

export type PrivateKeyInputErrorCode =
    /** Empty after trimming. */
    | "EMPTY"
    /** Neither 64 hex digits nor a valid Base58Check string, or a WIF with an unknown version / bad payload. (「形式が不正です」) */
    | "BAD_FORMAT"
    /** WIF version 0x80. (「メインネットの鍵は使えません」) */
    | "MAINNET_KEY"
    /** Testnet WIF without the 0x01 compression flag. */
    | "UNCOMPRESSED_WIF"
    /** d = 0 or d ≥ n. */
    | "OUT_OF_RANGE"

export interface PrivateKeyInputError {
    readonly code: PrivateKeyInputErrorCode
    readonly message: string
}

export interface ParsedPrivateKey {
    readonly priv: PrivateKey
    /** 32-byte big-endian scalar (needed for SPEC §8.5 local-index keys). */
    readonly priv32: Uint8Array
    readonly pub33: PubKey33
    readonly format: "hex" | "wif"
}

function keyErr(code: PrivateKeyInputErrorCode, message: string): { ok: false; error: PrivateKeyInputError } {
    return err({ code, message })
}

/** Parse a login input (64-hex or testnet compressed WIF) per SPEC §1.2. */
export function parsePrivateKeyInput(input: string): Result<ParsedPrivateKey, PrivateKeyInputError> {
    const s = typeof input === "string" ? input.trim() : ""
    if (s === "") return keyErr("EMPTY", "empty input")
    let b32: Uint8Array
    let format: "hex" | "wif"
    if (/^[0-9a-fA-F]{64}$/.test(s)) {
        b32 = new Uint8Array(32)
        for (let i = 0; i < 32; i++) b32[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
        format = "hex"
    } else {
        const payload = base58CheckDecode(s)
        if (payload === null || payload.length < 1) return keyErr("BAD_FORMAT", "not 64 hex digits or a valid WIF")
        const version = payload[0]
        if (version === WIF_VERSION_MAINNET) return keyErr("MAINNET_KEY", "mainnet keys are not accepted")
        if (version !== WIF_VERSION_TESTNET) return keyErr("BAD_FORMAT", "unknown WIF version")
        const rest = payload.subarray(1)
        if (rest.length === 32) return keyErr("UNCOMPRESSED_WIF", "uncompressed WIF is not accepted")
        if (rest.length !== 33 || rest[32] !== 0x01) return keyErr("BAD_FORMAT", "malformed WIF payload")
        b32 = rest.slice(0, 32)
        format = "wif"
    }
    const priv = privateKeyFromBytes(b32)
    if (priv === null) return keyErr("OUT_OF_RANGE", "private key must satisfy 1 ≤ d ≤ n−1")
    return ok({ priv, priv32: b32, pub33: publicKeyOf(priv), format })
}

/** Testnet compressed WIF (`toWif([0xef])`). Throws on an out-of-range key. */
export function toTestnetWif(priv: PrivateKey): string {
    if (!isValidPrivateScalar(privateKeyToBytes(priv))) throw new RangeError("private key out of range")
    return priv.toWif([WIF_VERSION_TESTNET])
}

export interface GeneratedKey {
    readonly priv: PrivateKey
    readonly priv32: Uint8Array
    readonly pub33: PubKey33
    readonly wif: string
}

/**
 * SPEC §1.1: `PrivateKey.fromRandom()`, range assertion, testnet WIF output,
 * and a re-parse through {@link parsePrivateKeyInput} that must give back the same key.
 */
export function generatePrivateKey(): GeneratedKey {
    for (let attempt = 0; attempt < 8; attempt++) {
        const priv = PrivateKey.fromRandom()
        const priv32 = privateKeyToBytes(priv)
        if (!isValidPrivateScalar(priv32)) continue
        const wif = toTestnetWif(priv)
        const back = parsePrivateKeyInput(wif)
        if (!back.ok || !bytesEqual(back.value.priv32, priv32)) throw new Error("generated key failed WIF round-trip")
        return { priv, priv32, pub33: publicKeyOf(priv), wif }
    }
    throw new Error("could not generate a valid private key")
}

// ---------------------------------------------------------------------------
// SPEC §1.3 counterparty public key.

export type CounterpartyPubErrorCode =
    | "EMPTY"
    /** Looks like a P2PKH/P2SH address (m/n/1/2/3…). */
    | "ADDRESS"
    /** Looks like a WIF private key. */
    | "WIF"
    /** Anything else: 04/06/07 forms, x ≥ p, not on curve, bad hex… (「圧縮公開鍵（02/03 で始まる 66 桁）を入力してください」) */
    | "NOT_COMPRESSED_PUBKEY"
    /** Equal to the caller's own public key. */
    | "SELF"

export interface CounterpartyPubError {
    readonly code: CounterpartyPubErrorCode
    readonly message: string
}

export interface ParsedPublicKey {
    readonly pub: PublicKey
    readonly pub33: PubKey33
    /** Lower-case 66-hex. */
    readonly hex: string
}

const B58 = "[1-9A-HJ-NP-Za-km-z]"
const ADDRESS_LIKE = new RegExp(`^[mn123]${B58}{25,34}$`)
const WIF_LIKE = new RegExp(`^[59KLc]${B58}{50,51}$`)

/** Parse the counterparty's compressed public key per SPEC §1.3. */
export function parseCounterpartyPub(input: string, selfPub?: PubKey33): Result<ParsedPublicKey, CounterpartyPubError> {
    const s = typeof input === "string" ? input.trim() : ""
    if (s === "") return err({ code: "EMPTY", message: "empty input" })
    const lower = s.toLowerCase()
    if (/^0[23][0-9a-f]{64}$/.test(lower)) {
        try {
            const pub = PublicKey.fromString(lower)
            const hex = pub.encode(true, "hex") as string
            if (pub.validate() && hex === lower) {
                const pub33 = publicKeyToBytes(pub)
                if (selfPub !== undefined && bytesEqual(pub33, selfPub)) {
                    return err({ code: "SELF", message: "this is your own public key" })
                }
                return ok({ pub, pub33, hex })
            }
        } catch {
            // fall through
        }
        return err({ code: "NOT_COMPRESSED_PUBKEY", message: "not a valid compressed public key" })
    }
    const payload = base58CheckDecode(s)
    if (payload !== null) {
        const v = payload[0]
        if (payload.length === 21 && (v === 0x00 || v === 0x6f || v === 0x05 || v === 0xc4)) {
            return err({
                code: "ADDRESS",
                message: "an address cannot be used; enter the compressed public key",
            })
        }
        if (
            (payload.length === 33 || payload.length === 34) &&
            (v === WIF_VERSION_MAINNET || v === WIF_VERSION_TESTNET)
        ) {
            return err({ code: "WIF", message: "this looks like a private key (WIF); never share it" })
        }
    }
    if (WIF_LIKE.test(s)) return err({ code: "WIF", message: "this looks like a private key (WIF); never share it" })
    if (ADDRESS_LIKE.test(s))
        return err({
            code: "ADDRESS",
            message: "an address cannot be used; enter the compressed public key",
        })
    return err({
        code: "NOT_COMPRESSED_PUBKEY",
        message: "enter a compressed public key (66 hex digits starting with 02/03)",
    })
}

// ---------------------------------------------------------------------------
// Fingerprints.

/** fp = hex(H(pub33))[0:8]. */
export function fp(pub33: PubKey33): string {
    return toHex(sha256(pub33)).slice(0, 8)
}

/** fpLong = hex(H(pub33))[0:20] (80 bits). */
export function fpLong(pub33: PubKey33): string {
    return toHex(sha256(pub33)).slice(0, 20)
}

/** Group a fingerprint into 4-character blocks for display ("abcd ef01"). */
export function formatFingerprint(f: string, separator = " "): string {
    return (f.match(/.{1,4}/g) ?? []).join(separator)
}
