/*
 * パスキーだけのアカウント。secp256k1 の秘密鍵を WebAuthn の PRF の出力から作る。
 * 同じパスキーなら、同期した別の端末でも同じ鍵になる。サーバーには何も送らず、RP はこのホストにする。
 *
 *   prf  = PRF(credential, salt = SHA-256("PrintHash/passkey/prf/v1"))
 *   priv = SHA-256("PrintHash/passkey/key/v1" || prf)
 *          （まずあり得ないが、スカラーの範囲外なら末尾に数を足して作り直す）
 */
import { parsePrivateKeyInput, toHex } from "@printhash/bsc"

export type PasskeyErrorCode = "unsupported" | "prf-unsupported" | "cancelled" | "failed"

export class PasskeyError extends Error {
    constructor(readonly code: PasskeyErrorCode) {
        super(code)
        this.name = "PasskeyError"
    }
}

const enc = new TextEncoder()

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
    const len = parts.reduce((n, p) => n + p.length, 0)
    const buf = new Uint8Array(len)
    let o = 0
    for (const p of parts) {
        buf.set(p, o)
        o += p.length
    }
    return new Uint8Array(await crypto.subtle.digest("SHA-256", buf))
}

async function prfSalt(): Promise<Uint8Array> {
    return sha256(enc.encode("PrintHash/passkey/prf/v1"))
}

/* PRF の出力から 64 桁の 16 進の秘密鍵を作る */
export async function privateKeyHexFromPrf(prf: Uint8Array): Promise<string> {
    const tag = enc.encode("PrintHash/passkey/key/v1")
    for (let i = 0; i < 256; i++) {
        const h = await sha256(tag, prf, i === 0 ? new Uint8Array() : Uint8Array.of(i))
        const hex = toHex(h)
        if (parsePrivateKeyInput(hex).ok) return hex
    }
    throw new PasskeyError("failed")
}

export function passkeySupported(): boolean {
    return (
        typeof window !== "undefined" &&
        typeof window.PublicKeyCredential === "function" &&
        typeof navigator !== "undefined" &&
        !!navigator.credentials
    )
}

export function toPasskeyError(e: unknown): PasskeyError {
    if (e instanceof PasskeyError) return e
    const name = e instanceof DOMException ? e.name : ""
    if (name === "NotAllowedError" || name === "AbortError") return new PasskeyError("cancelled")
    return new PasskeyError("failed")
}

function prfFirst(cred: PublicKeyCredential): Uint8Array | null {
    const ext = cred.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }
    const first = ext.prf?.results?.first
    if (!first) return null
    return first instanceof ArrayBuffer
        ? new Uint8Array(first)
        : new Uint8Array((first as ArrayBufferView).buffer.slice(0) as ArrayBuffer)
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
}

export interface PasskeyAuthResult {
    readonly prf: Uint8Array
    readonly credId: string
}

function base64url(bytes: Uint8Array): string {
    let bin = ""
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

async function evaluate(allow?: ArrayBuffer, mediation?: string): Promise<PasskeyAuthResult> {
    const salt = await prfSalt()
    const cred = (await navigator.credentials.get({
        ...(mediation ? { mediation: mediation as CredentialMediationRequirement } : {}),
        publicKey: {
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            rpId: window.location.hostname,
            userVerification: "required",
            ...(allow ? { allowCredentials: [{ type: "public-key" as const, id: allow }] } : {}),
            extensions: { prf: { eval: { first: bufferOf(salt) } } } as AuthenticationExtensionsClientInputs,
        },
    })) as PublicKeyCredential | null
    if (!cred) throw new PasskeyError("cancelled")
    const prf = prfFirst(cred)
    if (!prf) throw new PasskeyError("prf-unsupported")
    return { prf, credId: base64url(new Uint8Array(cred.rawId)) }
}

/* 既存のパスキーで認証し、PRF 出力と credential ID を返す */
export async function passkeyAuthenticate(): Promise<PasskeyAuthResult> {
    if (!passkeySupported()) throw new PasskeyError("unsupported")
    try {
        const res = await evaluate()
        markKnown()
        return res
    } catch (e) {
        throw toPasskeyError(e)
    }
}

/* 既存のパスキーでログインし、作った秘密鍵を返す */
export async function passkeyLogin(): Promise<string> {
    return await privateKeyHexFromPrf((await passkeyAuthenticate()).prf)
}

/* 新しいパスキーを作り、PRF 出力と credential ID を返す */
export async function passkeyCreateCredential(name: string): Promise<PasskeyAuthResult> {
    if (!passkeySupported()) throw new PasskeyError("unsupported")
    try {
        const salt = await prfSalt()
        const label = name.trim() || "PrintHash"
        const cred = (await navigator.credentials.create({
            publicKey: {
                challenge: crypto.getRandomValues(new Uint8Array(32)),
                rp: { id: window.location.hostname, name: "PrintHash" },
                user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: label },
                pubKeyCredParams: [
                    { type: "public-key", alg: -7 },
                    { type: "public-key", alg: -257 },
                ],
                authenticatorSelection: {
                    residentKey: "required",
                    requireResidentKey: true,
                    userVerification: "required",
                },
                extensions: { prf: { eval: { first: bufferOf(salt) } } } as AuthenticationExtensionsClientInputs,
            },
        })) as PublicKeyCredential | null
        if (!cred) throw new PasskeyError("cancelled")
        const credId = base64url(new Uint8Array(cred.rawId))
        const direct = prfFirst(cred)
        if (direct) {
            markKnown()
            return { prf: direct, credId }
        }
        const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } }
        if (ext.prf?.enabled === false) throw new PasskeyError("prf-unsupported")
        // 作成では PRF を返さず、認証でだけ返す認証器がある
        const res = await evaluate(cred.rawId)
        markKnown()
        return res
    } catch (e) {
        throw toPasskeyError(e)
    }
}

/* 新しいパスキー（アカウント）を作り、その秘密鍵を返す */
export async function passkeyCreate(name: string): Promise<string> {
    return await privateKeyHexFromPrf((await passkeyCreateCredential(name)).prf)
}

/* このブラウザで一度パスキーが使えた印。次からはログインに直行する */
const KNOWN_KEY = "printhash:passkey:known"

function markKnown(): void {
    try {
        window.localStorage.setItem(KNOWN_KEY, "1")
    } catch {
        // 印が残らなくても次に作成を挟むだけ
    }
}

function isKnown(): boolean {
    try {
        return window.localStorage.getItem(KNOWN_KEY) === "1"
    } catch {
        return false
    }
}

async function immediateGetSupported(): Promise<boolean> {
    try {
        const f = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> })
            .getClientCapabilities
        return !!(f && (await f()).immediateGet)
    } catch {
        return false
    }
}

/*
 * 1 つのボタンで、既存のパスキーでログインし、無ければ（または閉じられたら）その場で作る。
 * immediate に対応したブラウザでは、初めての人には作成のダイアログだけが出る
 */
export async function passkeyContinueAuth(): Promise<PasskeyAuthResult> {
    if (!passkeySupported()) throw new PasskeyError("unsupported")
    const known = isKnown()
    try {
        let auth: PasskeyAuthResult
        if (!known && (await immediateGetSupported())) {
            try {
                auth = await evaluate(undefined, "immediate")
            } catch (e) {
                // 対応と言いながら受け付けない（TypeError）ブラウザでは、普通に尋ねる
                if (!(e instanceof TypeError)) throw e
                auth = await evaluate()
            }
        } else {
            auth = await evaluate()
        }
        markKnown()
        return auth
    } catch (e) {
        const err = toPasskeyError(e)
        if (err.code !== "cancelled" || known) throw err
    }
    const d = new Date()
    const auth = await passkeyCreateCredential(
        `PrintHash ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    )
    markKnown()
    return auth
}

export async function passkeyContinue(): Promise<string> {
    return await privateKeyHexFromPrf((await passkeyContinueAuth()).prf)
}
