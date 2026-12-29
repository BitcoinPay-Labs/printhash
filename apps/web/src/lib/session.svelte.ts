/*
 * 画面から読むログインの状態。中身は session.ts にあり、ここでは Svelte の反応と鍵の画面の開け閉めだけを足す
 */
import { isCryptoAvailable } from "@printhash/bsc"
import { fromStore } from "svelte/store"
import {
    captureSession,
    logout as endSession,
    hydrateSession,
    isSessionCurrent,
    type SessionKey,
    sessionHoldStore,
    sessionStore,
    syncSessionAcrossTabs,
} from "./session.js"
import {
    type AccountProfile,
    type ContactEntry,
    type ContactInput,
    EMPTY_PROFILE,
    loadAccountVault,
    newContactId,
    type PasskeyEntry,
    saveAccountContacts,
    saveAccountProfile,
    unlinkPasskeyFromAccount,
} from "./vault.js"

const state = fromStore(sessionStore)
const holds = fromStore(sessionHoldStore)

class Session {
    /* 安全な接続（HTTPS か localhost）で WebCrypto が使えるか。調べる前は unknown */
    secure = $state<"unknown" | "ok" | "blocked">("unknown")
    keyPanelOpen = $state(false)
    profile = $state<AccountProfile>(EMPTY_PROFILE)
    passkeys = $state<PasskeyEntry[]>([])
    contacts = $state<ContactEntry[]>([])
    vaultLoading = $state(false)
    private loadedPubHex: string | null = null

    /* 鍵を読み終えるまで false。サーバーの描画とその直後は鍵の画面を出さない */
    get ready(): boolean {
        return this.secure !== "unknown" && (this.secure === "blocked" || state.current.phase !== "loading")
    }

    get key(): SessionKey | null {
        const s = state.current
        return s.phase === "ready" ? s.key : null
    }

    /* 取り消せない送信の途中。ログアウトを押せなくする */
    get logoutBlocked(): boolean {
        return holds.current.holds.length > 0
    }

    /* ブラウザで一度だけ呼ぶ。返す関数でタブ間の追従を止める */
    start(): () => void {
        const ok = isCryptoAvailable()
        this.secure = ok ? "ok" : "blocked"
        if (!ok) return () => {}
        hydrateSession()
        const stopStore = sessionStore.subscribe((s) => {
            if (s.phase === "ready") {
                if (this.loadedPubHex !== s.key.pubHex) {
                    this.loadedPubHex = s.key.pubHex
                    this.profile = EMPTY_PROFILE
                    this.passkeys = []
                    this.contacts = []
                    void this.refreshVault()
                }
            } else {
                this.loadedPubHex = null
                this.profile = EMPTY_PROFILE
                this.passkeys = []
                this.contacts = []
            }
        })
        const stopTabs = syncSessionAcrossTabs()
        return () => {
            stopStore()
            stopTabs()
        }
    }

    async refreshVault(): Promise<void> {
        const key = this.key
        const cap = captureSession()
        if (!key || !cap) return
        this.vaultLoading = true
        try {
            const loaded = await loadAccountVault(key)
            if (!isSessionCurrent(cap)) return
            this.profile = loaded.profile
            this.passkeys = loaded.passkeys
            this.contacts = loaded.contacts
        } finally {
            if (isSessionCurrent(cap)) this.vaultLoading = false
        }
    }

    async saveProfile(profile: AccountProfile): Promise<boolean> {
        const key = this.key
        const cap = captureSession()
        if (!key || !cap) return false
        const saved = await saveAccountProfile(key, profile)
        if (!isSessionCurrent(cap)) return false
        this.profile = saved
        return true
    }

    async removePasskey(prfHash: string): Promise<void> {
        const key = this.key
        const cap = captureSession()
        if (!key || !cap) return
        await unlinkPasskeyFromAccount(key.pubHex, prfHash)
        if (!isSessionCurrent(cap)) return
        this.passkeys = this.passkeys.filter((p) => p.prfHash !== prfHash)
    }

    async upsertContact(input: ContactInput, id?: string): Promise<ContactEntry | null> {
        const key = this.key
        const cap = captureSession()
        if (!key || !cap) return null
        const now = Date.now()
        const existing = id ? this.contacts.find((c) => c.id === id) : undefined
        const entry: ContactEntry = {
            id: existing ? existing.id : newContactId(),
            name: (input.name ?? "").trim(),
            company: (input.company ?? "").trim(),
            email: (input.email ?? "").trim(),
            pubHex: (input.pubHex ?? "").trim().toLowerCase(),
            note: (input.note ?? "").trim(),
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now,
        }
        const next = existing ? this.contacts.map((c) => (c.id === existing.id ? entry : c)) : [entry, ...this.contacts]
        const saved = await saveAccountContacts(key, next)
        if (!isSessionCurrent(cap)) return null
        this.contacts = saved
        return entry
    }

    async removeContact(id: string): Promise<boolean> {
        const key = this.key
        const cap = captureSession()
        if (!key || !cap) return false
        const next = this.contacts.filter((c) => c.id !== id)
        const saved = await saveAccountContacts(key, next)
        if (!isSessionCurrent(cap)) return false
        this.contacts = saved
        return true
    }

    logout(): boolean {
        const done = endSession()
        if (done) {
            this.keyPanelOpen = false
            this.loadedPubHex = null
            this.profile = EMPTY_PROFILE
            this.passkeys = []
            this.contacts = []
        }
        return done
    }
}

export const session = new Session()
