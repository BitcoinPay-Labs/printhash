// スポンサー鍵。testnet の WIF を厳格に読み（版数を明示的に検査）、アドレスと P2PKH を作る

import { Hash, type PrivateKey } from "@bsv/sdk"
import {
    base58CheckDecode,
    base58CheckEncode,
    bytesEqual,
    concatBytes,
    privateKeyFromBytes,
    privateKeyToBytes,
    publicKeyOf,
    toTestnetWif,
    WIF_VERSION_MAINNET,
    WIF_VERSION_TESTNET,
} from "@printhash/bsc"
import type { Random } from "./util"

export const TESTNET_ADDRESS_VERSION = 0x6f

export type WifErrorCode = "BAD_WIF" | "MAINNET_KEY" | "UNCOMPRESSED" | "KEY_RANGE"

export class WifError extends Error {
    readonly code: WifErrorCode
    constructor(code: WifErrorCode, message: string) {
        super(message)
        this.name = "WifError"
        this.code = code
    }
}

/** 圧縮 testnet WIF（版数 0xef、32B + 0x01、1 ≤ d ≤ n−1）。mod n で縮約しない */
export function parseTestnetWif(s: string): PrivateKey {
    const body = base58CheckDecode(s.trim())
    if (body === null || body.length < 1) throw new WifError("BAD_WIF", "malformed WIF")
    const version = body[0]
    if (version === WIF_VERSION_MAINNET) throw new WifError("MAINNET_KEY", "mainnet keys cannot be used")
    if (version !== WIF_VERSION_TESTNET) throw new WifError("BAD_WIF", "malformed WIF")
    const payload = body.subarray(1)
    if (payload.length === 32) throw new WifError("UNCOMPRESSED", "uncompressed WIF is not accepted")
    if (payload.length !== 33 || payload[32] !== 0x01) throw new WifError("BAD_WIF", "malformed WIF")
    const k = privateKeyFromBytes(payload.slice(0, 32))
    if (k === null) throw new WifError("KEY_RANGE", "private key out of range (must be 1 <= d <= n-1)")
    return k
}

export function encodeTestnetWif(k: PrivateKey): string {
    return toTestnetWif(k)
}

/** 新しい鍵。範囲検査と WIF の往復を確かめる */
export function generateKey(random: Random): PrivateKey {
    for (let i = 0; i < 16; i++) {
        const k = privateKeyFromBytes(random(32))
        if (k === null) continue
        const back = parseTestnetWif(encodeTestnetWif(k))
        if (!bytesEqual(privateKeyToBytes(back), privateKeyToBytes(k)))
            throw new Error("generated key does not round-trip")
        return k
    }
    throw new Error("could not generate a key")
}

export function hash160(b: Uint8Array): Uint8Array {
    return Uint8Array.from(Hash.hash160(Array.from(b)))
}

/** OP_DUP OP_HASH160 <h160(pub33)> OP_EQUALVERIFY OP_CHECKSIG */
export function p2pkhScript(pub33: Uint8Array): Uint8Array {
    return p2pkhScriptFromHash(hash160(pub33))
}

function p2pkhScriptFromHash(h: Uint8Array): Uint8Array {
    return concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), h, Uint8Array.of(0x88, 0xac))
}

export function testnetAddress(pub33: Uint8Array): string {
    return base58CheckEncode(concatBytes(Uint8Array.of(TESTNET_ADDRESS_VERSION), hash160(pub33)))
}

/** P2PKH アドレス（testnet か mainnet の版数）を locking script にする */
export function p2pkhScriptFromAddress(addr: string): Uint8Array | null {
    const body = base58CheckDecode(addr)
    if (body === null || body.length !== 21) return null
    if (body[0] !== TESTNET_ADDRESS_VERSION && body[0] !== 0x00) return null
    return p2pkhScriptFromHash(body.subarray(1))
}

export interface SponsorKey {
    readonly priv: PrivateKey
    readonly pub33: Uint8Array
    readonly address: string
    readonly lockScript: Uint8Array
}

export function sponsorKey(priv: PrivateKey): SponsorKey {
    const pub33 = publicKeyOf(priv)
    return { priv, pub33, address: testnetAddress(pub33), lockScript: p2pkhScript(pub33) }
}
