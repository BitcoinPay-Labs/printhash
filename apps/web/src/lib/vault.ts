/*
 * 複数パスキーとアカウント情報（名前・メールアドレス）の暗号化保管。
 * パスキーの PRF から導出した鍵でアカウント秘密鍵をラップ（AES-256-GCM）し、
 * 1 つのアカウントに複数パスキー、または 1 つのパスキーに複数アカウントを紐づけられる。
 * サーバー（/v1/vault/*）と localStorage の両方へ暗号文のまま同期する。
 */
import { fp, fpLong, parsePrivateKeyInput, toHex } from "@printhash/bsc"
import { type PasskeyAuthResult, privateKeyHexFromPrf } from "./passkey.js"
import type { KeyValueStorage } from "./session.js"

export const VAULT_STORAGE_KEY = "printhash:vault:v1"

export interface AccountProfile {
    readonly name: string
    readonly email: string
}

export interface PasskeyEntry {
    readonly prfHash: string
    readonly credId: string
    readonly label: string
    readonly createdAt: number
}

export interface StoredPasskeyLink extends PasskeyEntry {
    readonly pubHex: string
    readonly wrappedPriv: string
    readonly iv: string
}

export interface StoredEncryptedProfile {
    readonly encProfile: string
    readonly iv: string
    readonly updatedAt: number
}

export interface ContactEntry {
    readonly id: string
    readonly name: string
    readonly company: string
    readonly email: string
    readonly pubHex: string
    readonly note: string
    readonly createdAt: number
    readonly updatedAt: number
}

export interface ContactInput {
    readonly name?: string
    readonly company?: string
    readonly email?: string
    readonly pubHex?: string
    readonly note?: string
}

export interface StoredEncryptedContacts {
    readonly encContacts: string
    readonly iv: string
    readonly updatedAt: number
}

export interface ResolvedPasskeyAccount {
    readonly privHex: string
    readonly pubHex: string
    readonly fp: string
    readonly fpLong: string
    readonly profile: AccountProfile
}

export interface VaultOptions {
    readonly storage?: KeyValueStorage | null
    readonly fetch?: typeof globalThis.fetch | null
    readonly now?: () => number
}

interface LocalVaultData {
    links: StoredPasskeyLink[]
    profiles: Record<string, StoredEncryptedProfile>
    contacts: Record<string, StoredEncryptedContacts>
}

const enc = new TextEncoder()
const dec = new TextDecoder()

export const EMPTY_PROFILE: AccountProfile = { name: "", email: "" }

function defaultStorage(): KeyValueStorage | null {
    try {
        return typeof window !== "undefined" && window.localStorage ? window.localStorage : null
    } catch {
        return null
    }
}

function defaultFetch(): typeof globalThis.fetch | null {
    return typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null
}

function toBase64(bytes: Uint8Array): string {
    let bin = ""
    for (const b of bytes) bin += String.fromCharCode(b)
    return btoa(bin)
}

function fromBase64(s: string): Uint8Array | null {
    try {
        const bin = atob(s)
        const out = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
        return out
    } catch {
        return null
    }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
    const len = parts.reduce((n, p) => n + p.length, 0)
    const buf = new Uint8Array(len)
    let off = 0
    for (const p of parts) {
        buf.set(p, off)
        off += p.length
    }
    return new Uint8Array(await crypto.subtle.digest("SHA-256", buf))
}

async function importAesKey(raw32: Uint8Array): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", toArrayBuffer(raw32), { name: "AES-GCM" }, false, ["encrypt", "decrypt"])
}

/* パスキーの PRF からサーバー照会用の不透明 ID（64 桁 hex）を作る */
export async function derivePrfHash(prf: Uint8Array): Promise<string> {
    return toHex(await sha256(enc.encode("PrintHash/passkey/id/v1"), prf))
}

async function deriveWrapKey(prf: Uint8Array): Promise<CryptoKey> {
    return importAesKey(await sha256(enc.encode("PrintHash/passkey/wrap/v1"), prf))
}

async function deriveProfileKey(priv32: Uint8Array): Promise<CryptoKey> {
    return importAesKey(await sha256(enc.encode("PrintHash/account/profile/v1"), priv32))
}

async function deriveContactsKey(priv32: Uint8Array): Promise<CryptoKey> {
    return importAesKey(await sha256(enc.encode("PrintHash/account/contacts/v1"), priv32))
}

export function newContactId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
    return toHex(crypto.getRandomValues(new Uint8Array(16)))
}

export function hasContactContent(input: ContactInput): boolean {
    return Boolean(
        input.name?.trim() ||
            input.company?.trim() ||
            input.email?.trim() ||
            input.pubHex?.trim() ||
            input.note?.trim(),
    )
}

function normalizeContact(raw: Partial<ContactEntry>): ContactEntry | null {
    const id = typeof raw.id === "string" && raw.id.trim() !== "" ? raw.id.trim() : null
    if (!id) return null
    const name = typeof raw.name === "string" ? raw.name.trim() : ""
    const company = typeof raw.company === "string" ? raw.company.trim() : ""
    const email = typeof raw.email === "string" ? raw.email.trim() : ""
    const pubHex = typeof raw.pubHex === "string" ? raw.pubHex.trim().toLowerCase() : ""
    const note = typeof raw.note === "string" ? raw.note.trim() : ""
    const createdAt = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0
    const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt
    return { id, name, company, email, pubHex, note, createdAt, updatedAt }
}

export async function wrapPrivateKey(
    priv32: Uint8Array,
    prf: Uint8Array,
): Promise<{ wrappedPriv: string; iv: string }> {
    const key = await deriveWrapKey(prf)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(priv32)),
    )
    return { wrappedPriv: toBase64(ct), iv: toBase64(iv) }
}

export async function unwrapPrivateKey(
    wrappedPriv: string,
    ivStr: string,
    prf: Uint8Array,
): Promise<Uint8Array | null> {
    const ct = fromBase64(wrappedPriv)
    const iv = fromBase64(ivStr)
    if (!ct || !iv || iv.length !== 12) return null
    try {
        const key = await deriveWrapKey(prf)
        const plain = new Uint8Array(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(ct)),
        )
        return plain.length === 32 ? plain : null
    } catch {
        return null
    }
}

export async function encryptProfile(
    profile: AccountProfile,
    priv32: Uint8Array,
): Promise<{ encProfile: string; iv: string }> {
    const key = await deriveProfileKey(priv32)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const payload = enc.encode(JSON.stringify({ name: profile.name.trim(), email: profile.email.trim() }))
    const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(payload)),
    )
    return { encProfile: toBase64(ct), iv: toBase64(iv) }
}

export async function decryptProfile(
    encProfile: string,
    ivStr: string,
    priv32: Uint8Array,
): Promise<AccountProfile | null> {
    const ct = fromBase64(encProfile)
    const iv = fromBase64(ivStr)
    if (!ct || !iv || iv.length !== 12) return null
    try {
        const key = await deriveProfileKey(priv32)
        const plain = new Uint8Array(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(ct)),
        )
        const parsed = JSON.parse(dec.decode(plain)) as { name?: unknown; email?: unknown }
        return {
            name: typeof parsed.name === "string" ? parsed.name.trim() : "",
            email: typeof parsed.email === "string" ? parsed.email.trim() : "",
        }
    } catch {
        return null
    }
}

export async function encryptContacts(
    contacts: readonly ContactEntry[],
    priv32: Uint8Array,
): Promise<{ encContacts: string; iv: string }> {
    const key = await deriveContactsKey(priv32)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const payload = enc.encode(JSON.stringify(contacts))
    const ct = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(payload)),
    )
    return { encContacts: toBase64(ct), iv: toBase64(iv) }
}

export async function decryptContacts(
    encContacts: string,
    ivStr: string,
    priv32: Uint8Array,
): Promise<ContactEntry[] | null> {
    const ct = fromBase64(encContacts)
    const iv = fromBase64(ivStr)
    if (!ct || !iv || iv.length !== 12) return null
    try {
        const key = await deriveContactsKey(priv32)
        const plain = new Uint8Array(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv: toArrayBuffer(iv) }, key, toArrayBuffer(ct)),
        )
        const parsed = JSON.parse(dec.decode(plain)) as unknown
        if (!Array.isArray(parsed)) return null
        const out: ContactEntry[] = []
        for (const item of parsed) {
            if (typeof item !== "object" || item === null) continue
            const c = normalizeContact(item as Partial<ContactEntry>)
            if (c) out.push(c)
        }
        return out
    } catch {
        return null
    }
}

function readLocal(storage: KeyValueStorage | null): LocalVaultData {
    if (!storage) return { links: [], profiles: {}, contacts: {} }
    try {
        const raw = storage.getItem(VAULT_STORAGE_KEY)
        if (!raw) return { links: [], profiles: {}, contacts: {} }
        const parsed = JSON.parse(raw) as Partial<LocalVaultData>
        const links = Array.isArray(parsed.links) ? parsed.links : []
        const profiles = parsed.profiles && typeof parsed.profiles === "object" ? parsed.profiles : {}
        const contacts = parsed.contacts && typeof parsed.contacts === "object" ? parsed.contacts : {}
        return { links, profiles, contacts }
    } catch {
        return { links: [], profiles: {}, contacts: {} }
    }
}

function writeLocal(storage: KeyValueStorage | null, data: LocalVaultData): void {
    if (!storage) return
    try {
        storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(data))
    } catch {
        // 保存できなくても動作を止めない
    }
}

function upsertLocalLink(storage: KeyValueStorage | null, link: StoredPasskeyLink): void {
    const data = readLocal(storage)
    const idx = data.links.findIndex((l) => l.prfHash === link.prfHash && l.pubHex === link.pubHex)
    if (idx >= 0) data.links[idx] = link
    else data.links.push(link)
    writeLocal(storage, data)
}

function deleteLocalLink(storage: KeyValueStorage | null, prfHash: string, pubHex: string): void {
    const data = readLocal(storage)
    data.links = data.links.filter((l) => !(l.prfHash === prfHash && l.pubHex === pubHex))
    writeLocal(storage, data)
}

function upsertLocalProfile(storage: KeyValueStorage | null, pubHex: string, p: StoredEncryptedProfile): void {
    const data = readLocal(storage)
    data.profiles[pubHex] = p
    writeLocal(storage, data)
}

function upsertLocalContacts(storage: KeyValueStorage | null, pubHex: string, c: StoredEncryptedContacts): void {
    const data = readLocal(storage)
    data.contacts[pubHex] = c
    writeLocal(storage, data)
}

export function defaultPasskeyLabel(now: number = Date.now()): string {
    const d = new Date(now)
    return `Passkey ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

async function fetchRemoteByPrfHash(
    f: typeof globalThis.fetch | null,
    prfHash: string,
): Promise<{ links: StoredPasskeyLink[]; profiles: Record<string, StoredEncryptedProfile> } | null> {
    if (!f) return null
    try {
        const res = await f(`/v1/vault/passkey/${prfHash}`, { cache: "no-store" })
        if (!res.ok) return null
        const body = (await res.json()) as {
            links?: StoredPasskeyLink[]
            profiles?: Record<string, StoredEncryptedProfile>
        }
        return {
            links: Array.isArray(body.links) ? body.links : [],
            profiles: body.profiles && typeof body.profiles === "object" ? body.profiles : {},
        }
    } catch {
        return null
    }
}

async function pushRemoteLink(f: typeof globalThis.fetch | null, link: StoredPasskeyLink): Promise<void> {
    if (!f) return
    try {
        await f("/v1/vault/passkey", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                prfHash: link.prfHash,
                pubHex: link.pubHex,
                credId: link.credId,
                label: link.label,
                wrappedPriv: link.wrappedPriv,
                iv: link.iv,
            }),
        })
    } catch {
        // オフラインでもローカルに保存済み
    }
}

async function deleteRemoteLink(f: typeof globalThis.fetch | null, prfHash: string, pubHex: string): Promise<void> {
    if (!f) return
    try {
        await f("/v1/vault/passkey/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prfHash, pubHex }),
        })
    } catch {
        // オフラインでもローカルから削除済み
    }
}

async function fetchRemoteAccount(
    f: typeof globalThis.fetch | null,
    pubHex: string,
): Promise<{
    passkeys: PasskeyEntry[]
    profile: StoredEncryptedProfile | null
    contacts: StoredEncryptedContacts | null
} | null> {
    if (!f) return null
    try {
        const res = await f(`/v1/vault/account/${pubHex}`, { cache: "no-store" })
        if (!res.ok) return null
        const body = (await res.json()) as {
            passkeys?: PasskeyEntry[]
            profile?: StoredEncryptedProfile | null
            contacts?: StoredEncryptedContacts | null
        }
        return {
            passkeys: Array.isArray(body.passkeys) ? body.passkeys : [],
            profile: body.profile ?? null,
            contacts: body.contacts ?? null,
        }
    } catch {
        return null
    }
}

async function pushRemoteProfile(
    f: typeof globalThis.fetch | null,
    pubHex: string,
    encProfile: string,
    iv: string,
): Promise<void> {
    if (!f) return
    try {
        await f("/v1/vault/profile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pubHex, encProfile, iv }),
        })
    } catch {
        // オフラインでもローカルに保存済み
    }
}

async function pushRemoteContacts(
    f: typeof globalThis.fetch | null,
    pubHex: string,
    encContacts: string,
    iv: string,
): Promise<void> {
    if (!f) return
    try {
        await f("/v1/vault/contacts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pubHex, encContacts, iv }),
        })
    } catch {
        // オフラインでもローカルに保存済み
    }
}

/*
 * パスキー認証の結果から、このパスキーで開けるすべてのアカウントを復号して返す。
 * 紐づけがまだ無いパスキーは従来の直接導出鍵でアカウントを作り、次回以降のために紐づけを自動保存する。
 */
export async function resolvePasskeyAccounts(
    auth: PasskeyAuthResult,
    opts: VaultOptions = {},
): Promise<{ readonly prfHash: string; readonly accounts: ResolvedPasskeyAccount[] }> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch
    const now = opts.now ?? Date.now

    const prfHash = await derivePrfHash(auth.prf)
    const local = readLocal(storage)
    const remote = await fetchRemoteByPrfHash(f, prfHash)

    // リモート優先でマージし、ローカルキャッシュも更新する
    const mergedLinks = new Map<string, StoredPasskeyLink>()
    for (const l of local.links) {
        if (l.prfHash === prfHash) mergedLinks.set(l.pubHex, l)
    }
    if (remote) {
        for (const l of remote.links) {
            mergedLinks.set(l.pubHex, l)
            upsertLocalLink(storage, l)
        }
        for (const [pubHex, p] of Object.entries(remote.profiles)) {
            upsertLocalProfile(storage, pubHex, p)
        }
    }

    const profiles: Record<string, StoredEncryptedProfile> = {
        ...local.profiles,
        ...(remote?.profiles ?? {}),
    }

    const accounts: ResolvedPasskeyAccount[] = []
    for (const link of mergedLinks.values()) {
        const priv32 = await unwrapPrivateKey(link.wrappedPriv, link.iv, auth.prf)
        if (!priv32) continue
        const privHex = toHex(priv32)
        const parsed = parsePrivateKeyInput(privHex)
        if (!parsed.ok) {
            priv32.fill(0)
            continue
        }
        const pubHex = toHex(parsed.value.pub33)
        parsed.value.priv32.fill(0)
        if (pubHex !== link.pubHex) {
            priv32.fill(0)
            continue
        }
        const encP = profiles[pubHex]
        const profile = (encP ? await decryptProfile(encP.encProfile, encP.iv, priv32) : null) ?? EMPTY_PROFILE
        priv32.fill(0)
        accounts.push({
            privHex,
            pubHex,
            fp: fp(parsed.value.pub33),
            fpLong: fpLong(parsed.value.pub33),
            profile,
        })
    }

    // 紐づけが 1 件も無い場合は従来の直接導出鍵でログインし、このパスキーとの紐づけを自動保存する
    if (accounts.length === 0) {
        const legacyHex = await privateKeyHexFromPrf(auth.prf)
        const parsed = parsePrivateKeyInput(legacyHex)
        if (parsed.ok) {
            const pubHex = toHex(parsed.value.pub33)
            const encP = profiles[pubHex]
            const profile =
                (encP ? await decryptProfile(encP.encProfile, encP.iv, parsed.value.priv32) : null) ?? EMPTY_PROFILE
            const wrapped = await wrapPrivateKey(parsed.value.priv32, auth.prf)
            const link: StoredPasskeyLink = {
                prfHash,
                pubHex,
                credId: auth.credId,
                label: defaultPasskeyLabel(now()),
                wrappedPriv: wrapped.wrappedPriv,
                iv: wrapped.iv,
                createdAt: now(),
            }
            upsertLocalLink(storage, link)
            void pushRemoteLink(f, link)
            parsed.value.priv32.fill(0)
            accounts.push({
                privHex: legacyHex,
                pubHex,
                fp: fp(parsed.value.pub33),
                fpLong: fpLong(parsed.value.pub33),
                profile,
            })
        }
    }

    return { prfHash, accounts }
}

/*
 * 現在のアカウントにパスキー（新規または既存）を紐づける。
 * preserveLegacy=true のとき、まだ vault に記録が無い既存パスキーなら元の直接導出アカウントも残す。
 */
export async function linkPasskeyToAccount(
    key: { readonly priv32: Uint8Array; readonly pubHex: string },
    auth: PasskeyAuthResult,
    label: string,
    opts: VaultOptions & { readonly preserveLegacy?: boolean } = {},
): Promise<PasskeyEntry> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch
    const now = opts.now ?? Date.now

    const prfHash = await derivePrfHash(auth.prf)

    if (opts.preserveLegacy) {
        const local = readLocal(storage)
        const remote = await fetchRemoteByPrfHash(f, prfHash)
        const existingCount = local.links.filter((l) => l.prfHash === prfHash).length + (remote?.links.length ?? 0)
        if (existingCount === 0) {
            const legacyHex = await privateKeyHexFromPrf(auth.prf)
            const legacy = parsePrivateKeyInput(legacyHex)
            if (legacy.ok) {
                const legacyPub = toHex(legacy.value.pub33)
                if (legacyPub !== key.pubHex) {
                    const wrappedLegacy = await wrapPrivateKey(legacy.value.priv32, auth.prf)
                    const legacyLink: StoredPasskeyLink = {
                        prfHash,
                        pubHex: legacyPub,
                        credId: auth.credId,
                        label: defaultPasskeyLabel(now()),
                        wrappedPriv: wrappedLegacy.wrappedPriv,
                        iv: wrappedLegacy.iv,
                        createdAt: now() - 1,
                    }
                    upsertLocalLink(storage, legacyLink)
                    await pushRemoteLink(f, legacyLink)
                }
                legacy.value.priv32.fill(0)
            }
        }
    }

    const wrapped = await wrapPrivateKey(key.priv32, auth.prf)
    const link: StoredPasskeyLink = {
        prfHash,
        pubHex: key.pubHex,
        credId: auth.credId,
        label: label.trim() || defaultPasskeyLabel(now()),
        wrappedPriv: wrapped.wrappedPriv,
        iv: wrapped.iv,
        createdAt: now(),
    }
    upsertLocalLink(storage, link)
    await pushRemoteLink(f, link)
    return {
        prfHash: link.prfHash,
        credId: link.credId,
        label: link.label,
        createdAt: link.createdAt,
    }
}

export async function unlinkPasskeyFromAccount(
    pubHex: string,
    prfHash: string,
    opts: VaultOptions = {},
): Promise<void> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch
    deleteLocalLink(storage, prfHash, pubHex)
    await deleteRemoteLink(f, prfHash, pubHex)
}

export async function loadAccountVault(
    key: { readonly priv32: Uint8Array; readonly pubHex: string },
    opts: VaultOptions = {},
): Promise<{
    readonly profile: AccountProfile
    readonly passkeys: PasskeyEntry[]
    readonly contacts: ContactEntry[]
}> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch

    const local = readLocal(storage)
    const remote = await fetchRemoteAccount(f, key.pubHex)

    const passkeyMap = new Map<string, PasskeyEntry>()
    for (const l of local.links) {
        if (l.pubHex === key.pubHex) {
            passkeyMap.set(l.prfHash, {
                prfHash: l.prfHash,
                credId: l.credId,
                label: l.label,
                createdAt: l.createdAt,
            })
        }
    }
    if (remote) {
        for (const p of remote.passkeys) {
            passkeyMap.set(p.prfHash, p)
        }
    }

    const localP = local.profiles[key.pubHex] ?? null
    const remoteP = remote?.profile ?? null
    const chosen = remoteP && (!localP || remoteP.updatedAt >= localP.updatedAt) ? remoteP : localP
    if (remoteP) upsertLocalProfile(storage, key.pubHex, remoteP)

    const localC = local.contacts[key.pubHex] ?? null
    const remoteC = remote?.contacts ?? null
    const chosenC = remoteC && (!localC || remoteC.updatedAt >= localC.updatedAt) ? remoteC : localC
    if (remoteC && (!localC || remoteC.updatedAt >= localC.updatedAt)) {
        upsertLocalContacts(storage, key.pubHex, remoteC)
    }

    const profile = (chosen ? await decryptProfile(chosen.encProfile, chosen.iv, key.priv32) : null) ?? EMPTY_PROFILE
    const contacts = (chosenC ? await decryptContacts(chosenC.encContacts, chosenC.iv, key.priv32) : null) ?? []
    const passkeys = Array.from(passkeyMap.values()).sort((a, b) => a.createdAt - b.createdAt)
    return { profile, passkeys, contacts }
}

export async function saveAccountProfile(
    key: { readonly priv32: Uint8Array; readonly pubHex: string },
    profile: AccountProfile,
    opts: VaultOptions = {},
): Promise<AccountProfile> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch
    const now = opts.now ?? Date.now

    const clean: AccountProfile = { name: profile.name.trim(), email: profile.email.trim() }
    const encrypted = await encryptProfile(clean, key.priv32)
    const stored: StoredEncryptedProfile = {
        encProfile: encrypted.encProfile,
        iv: encrypted.iv,
        updatedAt: now(),
    }
    upsertLocalProfile(storage, key.pubHex, stored)
    await pushRemoteProfile(f, key.pubHex, encrypted.encProfile, encrypted.iv)
    return clean
}

export async function saveAccountContacts(
    key: { readonly priv32: Uint8Array; readonly pubHex: string },
    contacts: readonly ContactEntry[],
    opts: VaultOptions = {},
): Promise<ContactEntry[]> {
    const storage = opts.storage === undefined ? defaultStorage() : opts.storage
    const f = opts.fetch === undefined ? defaultFetch() : opts.fetch
    const now = opts.now ?? Date.now

    const clean: ContactEntry[] = []
    for (const item of contacts) {
        const c = normalizeContact(item)
        if (c) clean.push(c)
    }
    const encrypted = await encryptContacts(clean, key.priv32)
    const stored: StoredEncryptedContacts = {
        encContacts: encrypted.encContacts,
        iv: encrypted.iv,
        updatedAt: now(),
    }
    upsertLocalContacts(storage, key.pubHex, stored)
    await pushRemoteContacts(f, key.pubHex, encrypted.encContacts, encrypted.iv)
    return clean
}
