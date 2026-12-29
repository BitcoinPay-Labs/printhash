import { generatePrivateKey, toHex } from "@printhash/bsc"
import { describe, expect, it } from "vitest"
import type { PasskeyAuthResult } from "#lib/passkey.js"
import type { KeyValueStorage } from "#lib/session.js"
import {
    type ContactEntry,
    decryptContacts,
    decryptProfile,
    encryptContacts,
    encryptProfile,
    hasContactContent,
    linkPasskeyToAccount,
    loadAccountVault,
    resolvePasskeyAccounts,
    saveAccountContacts,
    saveAccountProfile,
    unlinkPasskeyFromAccount,
    unwrapPrivateKey,
    wrapPrivateKey,
} from "#lib/vault.js"

function memStorage(): KeyValueStorage {
    const map = new Map<string, string>()
    return {
        getItem: (k) => map.get(k) ?? null,
        setItem: (k, v) => {
            map.set(k, v)
        },
        removeItem: (k) => {
            map.delete(k)
        },
    }
}

function fakeAuth(seed: number): PasskeyAuthResult {
    const prf = new Uint8Array(32).fill(seed)
    return { prf, credId: `cred-${seed}` }
}

describe("vault: multi-passkey, shared passkey account picker, and encrypted profile", () => {
    it("wraps and unwraps a private key with PRF", async () => {
        const key = generatePrivateKey()
        const auth = fakeAuth(1)
        const wrapped = await wrapPrivateKey(key.priv32, auth.prf)
        const restored = await unwrapPrivateKey(wrapped.wrappedPriv, wrapped.iv, auth.prf)
        expect(restored).not.toBeNull()
        expect(toHex(restored!)).toBe(toHex(key.priv32))
        // 違うパスキーでは復号できない
        const wrong = await unwrapPrivateKey(wrapped.wrappedPriv, wrapped.iv, fakeAuth(2).prf)
        expect(wrong).toBeNull()
    })

    it("encrypts and decrypts account profile (name and email)", async () => {
        const key = generatePrivateKey()
        const enc = await encryptProfile({ name: "  space0 ", email: " shoei0205@gmail.com " }, key.priv32)
        const dec = await decryptProfile(enc.encProfile, enc.iv, key.priv32)
        expect(dec).toEqual({ name: "space0", email: "shoei0205@gmail.com" })
        const other = generatePrivateKey()
        expect(await decryptProfile(enc.encProfile, enc.iv, other.priv32)).toBeNull()
    })

    it("allows multiple passkeys on one account and unlinking one", async () => {
        const storage = memStorage()
        const opts = { storage, fetch: null }
        const acc = generatePrivateKey()
        const accRef = { priv32: acc.priv32, pubHex: toHex(acc.pub33) }

        await saveAccountProfile(accRef, { name: "space0", email: "space0@example.com" }, opts)
        const p1 = await linkPasskeyToAccount(accRef, fakeAuth(10), "MacBook", opts)
        const p2 = await linkPasskeyToAccount(accRef, fakeAuth(20), "iPhone", opts)

        const loaded = await loadAccountVault(accRef, opts)
        expect(loaded.profile).toEqual({ name: "space0", email: "space0@example.com" })
        expect(loaded.passkeys.map((p) => p.label)).toEqual(["MacBook", "iPhone"])

        const r1 = await resolvePasskeyAccounts(fakeAuth(10), opts)
        const r2 = await resolvePasskeyAccounts(fakeAuth(20), opts)
        expect(r1.accounts).toHaveLength(1)
        expect(r2.accounts).toHaveLength(1)
        expect(r1.accounts[0]?.pubHex).toBe(accRef.pubHex)
        expect(r2.accounts[0]?.pubHex).toBe(accRef.pubHex)
        expect(r1.accounts[0]?.profile).toEqual({ name: "space0", email: "space0@example.com" })

        await unlinkPasskeyFromAccount(accRef.pubHex, p1.prfHash, opts)
        const after = await loadAccountVault(accRef, opts)
        expect(after.passkeys.map((p) => p.prfHash)).toEqual([p2.prfHash])
    })

    it("returns multiple accounts when one passkey is linked to different accounts", async () => {
        const storage = memStorage()
        const opts = { storage, fetch: null }
        const sharedPasskey = fakeAuth(42)

        // 1 つ目のアカウント（既存パスキーで初回ログイン）
        const first = await resolvePasskeyAccounts(sharedPasskey, opts)
        expect(first.accounts).toHaveLength(1)
        const acc1 = first.accounts[0]!
        const acc1Priv32 = Uint8Array.from(acc1.privHex.match(/.{2}/g)!.map((h) => Number.parseInt(h, 16)))
        await saveAccountProfile(
            { priv32: acc1Priv32, pubHex: acc1.pubHex },
            { name: "space0", email: "shoei0205@gmail.com" },
            opts,
        )

        // 2 つ目のアカウントを作成して、同じパスキーを紐づける
        const acc2Gen = generatePrivateKey()
        const acc2Ref = { priv32: acc2Gen.priv32, pubHex: toHex(acc2Gen.pub33) }
        await saveAccountProfile(acc2Ref, { name: "YUL", email: "shoei0205@gmail.com" }, opts)
        await linkPasskeyToAccount(acc2Ref, sharedPasskey, "Shared Passkey", { ...opts, preserveLegacy: true })

        // 共有パスキーでログインすると 2 つのアカウントが選択候補として返る
        const resolved = await resolvePasskeyAccounts(sharedPasskey, opts)
        expect(resolved.accounts).toHaveLength(2)
        expect(resolved.accounts.map((a) => a.profile.name)).toEqual(["space0", "YUL"])
        expect(resolved.accounts.map((a) => a.profile.email)).toEqual(["shoei0205@gmail.com", "shoei0205@gmail.com"])
    })

    it("encrypts, decrypts, and persists optional-field contacts in vault", async () => {
        expect(hasContactContent({})).toBe(false)
        expect(hasContactContent({ name: "   ", email: "" })).toBe(false)
        expect(hasContactContent({ email: "alice@example.com" })).toBe(true)
        expect(hasContactContent({ pubHex: `02${"a".repeat(64)}` })).toBe(true)

        const acc = generatePrivateKey()
        const accRef = { priv32: acc.priv32, pubHex: toHex(acc.pub33) }
        const peer = generatePrivateKey()
        const peerPub = toHex(peer.pub33)

        const entries: ContactEntry[] = [
            {
                id: "c1",
                name: "山田 太郎",
                company: "株式会社サンプル",
                email: "taro@example.com",
                pubHex: peerPub,
                note: "営業部",
                createdAt: 1000,
                updatedAt: 1000,
            },
            {
                id: "c2",
                name: "",
                company: "",
                email: "only-email@example.com",
                pubHex: "",
                note: "",
                createdAt: 2000,
                updatedAt: 2000,
            },
            {
                id: "c3",
                name: "",
                company: "",
                email: "",
                pubHex: peerPub,
                note: "",
                createdAt: 3000,
                updatedAt: 3000,
            },
        ]

        const enc = await encryptContacts(entries, acc.priv32)
        const dec = await decryptContacts(enc.encContacts, enc.iv, acc.priv32)
        expect(dec).toEqual(entries)

        const other = generatePrivateKey()
        expect(await decryptContacts(enc.encContacts, enc.iv, other.priv32)).toBeNull()

        const storage = memStorage()
        let pushed: Record<string, unknown> | null = null
        const fakeFetch: typeof globalThis.fetch = (async (url, init) => {
            const u = String(url)
            if (u.endsWith("/v1/vault/contacts") && init?.method === "POST") {
                pushed = JSON.parse(String(init.body)) as Record<string, unknown>
                return new Response(JSON.stringify({ ok: true, updatedAt: 5000 }), { status: 200 })
            }
            if (u.includes("/v1/vault/account/") && pushed) {
                return new Response(
                    JSON.stringify({
                        passkeys: [],
                        profile: null,
                        contacts: {
                            encContacts: pushed.encContacts,
                            iv: pushed.iv,
                            updatedAt: 5000,
                        },
                    }),
                    { status: 200 },
                )
            }
            return new Response(JSON.stringify({ passkeys: [], profile: null, contacts: null }), { status: 200 })
        }) as typeof globalThis.fetch

        await saveAccountContacts(accRef, entries, { storage, fetch: fakeFetch, now: () => 4000 })
        expect(pushed).not.toBeNull()

        // ローカルが空でもリモートから復号して復元できる
        const freshStorage = memStorage()
        const loaded = await loadAccountVault(accRef, { storage: freshStorage, fetch: fakeFetch })
        expect(loaded.contacts).toEqual(entries)
    })
})
