/*
 * ログイン中の鍵（SPEC §1.1、§1.3、§8.5）。
 * 秘密鍵はメモリと localStorage にだけ置き、ログアウトまで残す（自動ログイン）。IndexedDB や Cookie には置かない。
 * ログアウトでは保存した値を消し、メモリのスカラーを 0 で埋め、ローカル索引の鍵と登録された後片付けを捨てる。
 * 非同期の処理は captureSession で始めたときのセッションを覚え、書く前に isSessionCurrent で確かめる。
 * 別の鍵で書き込まないため
 */
import {
    deriveLocalIndexKeys,
    fp,
    fpLong,
    type GeneratedKey,
    type LocalIndexKeys,
    type ParsedPrivateKey,
    type PrivateKeyInputError,
    parsePrivateKeyInput,
    type Result,
    toHex,
} from "@printhash/bsc"
import { createStore, type Store } from "./store.js"

/* @bsv/sdk の PrivateKey。SDK には @printhash/bsc を通してだけ触れる */
export type PrivateKey = ParsedPrivateKey["priv"]

export const SESSION_STORAGE_KEY = "printhash:session:v1"
/* モックの頃にこのタブへ残した印。読まずに消す */
const LEGACY_MOCK_SESSION_KEY = "printhash.session"

export interface SessionKey {
    readonly priv: PrivateKey
    /* 32 バイトのスカラー。ログアウトで 0 にする */
    readonly priv32: Uint8Array
    readonly pub33: Uint8Array
    /* 圧縮公開鍵の 66 桁の小文字の 16 進。画面では「あなたのアドレス」 */
    readonly pubHex: string
    readonly fp: string
    readonly fpLong: string
}

export type SessionState =
    | { readonly phase: "loading" }
    | { readonly phase: "anonymous" }
    | { readonly phase: "ready"; readonly key: SessionKey }

export interface KeyValueStorage {
    getItem(key: string): string | null
    setItem(key: string, value: string): void
    removeItem(key: string): void
}

export const sessionStore: Store<SessionState> = createStore<SessionState>({ phase: "loading" })

let localIndexKeys: { readonly pubHex: string; readonly keys: LocalIndexKeys } | null = null
const clearHooks = new Set<() => void>()

/*
 * ログイン、鍵の採用、ログアウトのたびに増やす。同じ鍵で入り直しても、前のセッションで始めた処理を見分けられる
 */
let sessionEpoch = 0

export interface SessionCapture {
    readonly epoch: number
    readonly pubHex: string
}

/*
 * 取り消せない送信の途中。結果（契約アドレスや応答の Tx）はこのセッションのものなので、終わるまでログアウトを断る
 */
export type SessionHold = "send-contract" | "send-response"

export const sessionHoldStore: Store<{ readonly holds: ReadonlyArray<SessionHold> }> = createStore({
    holds: [] as ReadonlyArray<SessionHold>,
})

function browserSessionStorage(): KeyValueStorage | null {
    try {
        if (typeof window === "undefined" || !window.localStorage) return null
        try {
            window.sessionStorage?.removeItem(LEGACY_MOCK_SESSION_KEY)
        } catch {
            // 消せなくても困らない
        }
        return window.localStorage
    } catch {
        // 保存を無効にした環境では読むだけで例外になる
        return null
    }
}

/*
 * 別のタブでのログインとログアウトに追従する。向こうでログアウトしたらこちらも抜け、別の鍵で入ったらそれに切り替える
 */
export function syncSessionAcrossTabs(): () => void {
    if (typeof window === "undefined") return () => {}
    const onStorage = (e: StorageEvent) => {
        if (e.key !== SESSION_STORAGE_KEY && e.key !== null) return
        const value = e.key === null ? null : e.newValue
        const cur = sessionStore.getState()
        if (value === null) {
            if (cur.phase === "ready") logout(null)
            return
        }
        const parsed = parsePrivateKeyInput(value)
        if (!parsed.ok) return
        const same = cur.phase === "ready" && cur.key.pubHex === toHex(parsed.value.pub33)
        parsed.value.priv32.fill(0)
        if (same) return
        if (cur.phase === "ready" && !logout(null)) return
        loginWithInput(value, null)
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
}

function toSessionKey(priv: PrivateKey, priv32: Uint8Array, pub33: Uint8Array): SessionKey {
    return {
        priv,
        priv32: priv32.slice(),
        pub33: pub33.slice(),
        pubHex: toHex(pub33),
        fp: fp(pub33),
        fpLong: fpLong(pub33),
    }
}

function persist(storage: KeyValueStorage | null, priv32: Uint8Array): void {
    if (storage === null) return
    try {
        storage.setItem(SESSION_STORAGE_KEY, toHex(priv32))
    } catch {
        // 保存できなければ、このページの中だけで鍵を持つ
    }
}

/* 保存した鍵を一度だけ読む。読めない値は消す */
export function hydrateSession(storage: KeyValueStorage | null = browserSessionStorage()): SessionState {
    const current = sessionStore.getState()
    if (current.phase !== "loading") return current
    let stored: string | null = null
    try {
        stored = storage?.getItem(SESSION_STORAGE_KEY) ?? null
    } catch {
        stored = null
    }
    if (stored !== null) {
        const parsed = parsePrivateKeyInput(stored)
        if (parsed.ok) {
            const key = toSessionKey(parsed.value.priv, parsed.value.priv32, parsed.value.pub33)
            parsed.value.priv32.fill(0)
            const next: SessionState = { phase: "ready", key }
            sessionEpoch += 1
            sessionStore.setState(next)
            return next
        }
        try {
            storage?.removeItem(SESSION_STORAGE_KEY)
        } catch {
            // 消せなくても読まないだけ
        }
    }
    const next: SessionState = { phase: "anonymous" }
    sessionStore.setState(next)
    return next
}

/* SPEC §1.2: 64 桁の 16 進か testnet の圧縮 WIF。解釈は @printhash/bsc に任せる */
export function loginWithInput(
    input: string,
    storage: KeyValueStorage | null = browserSessionStorage(),
): Result<SessionKey, PrivateKeyInputError> {
    const parsed = parsePrivateKeyInput(input)
    if (!parsed.ok) return parsed
    const key = toSessionKey(parsed.value.priv, parsed.value.priv32, parsed.value.pub33)
    parsed.value.priv32.fill(0)
    persist(storage, key.priv32)
    sessionEpoch += 1
    sessionStore.setState({ phase: "ready", key })
    return { ok: true, value: key }
}

/* SPEC §1.1: 控えを確かめたあとで、作った鍵を使い始める */
export function adoptGeneratedKey(
    generated: GeneratedKey,
    storage: KeyValueStorage | null = browserSessionStorage(),
): SessionKey {
    const key = toSessionKey(generated.priv, generated.priv32, generated.pub33)
    persist(storage, key.priv32)
    sessionEpoch += 1
    sessionStore.setState({ phase: "ready", key })
    return key
}

/*
 * ログアウト。送信の途中（holdSession）は断って false を返す。後片付けの 1 つが失敗しても残りは続ける
 */
export function logout(storage: KeyValueStorage | null = browserSessionStorage()): boolean {
    if (sessionHoldStore.getState().holds.length > 0) return false
    // ここから先、終わるセッションで始めた処理は何も書かない
    sessionEpoch += 1
    try {
        storage?.removeItem(SESSION_STORAGE_KEY)
    } catch {
        // 消せなくてもメモリからは消す
    }
    const s = sessionStore.getState()
    if (s.phase === "ready") s.key.priv32.fill(0)
    if (localIndexKeys !== null) {
        localIndexKeys.keys.lId.fill(0)
        localIndexKeys.keys.lEnc.fill(0)
        localIndexKeys = null
    }
    for (const hook of Array.from(clearHooks)) {
        try {
            hook()
        } catch {
            // 1 つの失敗でほかのデータを残さない
        }
    }
    sessionStore.setState({ phase: "anonymous" })
    return true
}

/* 取り消せない処理を始める。返した関数を呼ぶまでログアウトを断る。何度呼んでもよい */
export function holdSession(kind: SessionHold): () => void {
    sessionHoldStore.setState({ holds: [...sessionHoldStore.getState().holds, kind] })
    let released = false
    return () => {
        if (released) return
        released = true
        const holds = sessionHoldStore.getState().holds.slice()
        const i = holds.indexOf(kind)
        if (i >= 0) holds.splice(i, 1)
        sessionHoldStore.setState({ holds })
    }
}

export function logoutBlocked(): boolean {
    return sessionHoldStore.getState().holds.length > 0
}

export function captureSession(): SessionCapture | null {
    const key = currentSessionKey()
    return key === null ? null : { epoch: sessionEpoch, pubHex: key.pubHex }
}

export function isSessionCurrent(cap: SessionCapture | null): boolean {
    if (cap === null) return false
    const key = currentSessionKey()
    return key !== null && cap.epoch === sessionEpoch && cap.pubHex === key.pubHex
}

/* ログアウトで呼ぶ後片付けを登録する。復号した文書や下書きなどを捨てるのに使う */
export function onSessionCleared(hook: () => void): () => void {
    clearHooks.add(hook)
    return () => {
        clearHooks.delete(hook)
    }
}

export function currentSessionKey(): SessionKey | null {
    const s = sessionStore.getState()
    return s.phase === "ready" ? s.key : null
}

/* SPEC §8.5 のローカル索引の鍵。ログアウトまで覚えておく */
export function currentLocalIndexKeys(): LocalIndexKeys | null {
    const key = currentSessionKey()
    if (key === null) return null
    if (localIndexKeys === null || localIndexKeys.pubHex !== key.pubHex) {
        localIndexKeys = { pubHex: key.pubHex, keys: deriveLocalIndexKeys(key.priv32) }
    }
    return localIndexKeys.keys
}

/* テスト用。保存先に触れずに最初の状態へ戻す */
export function resetSessionForTests(): void {
    localIndexKeys = null
    clearHooks.clear()
    sessionEpoch += 1
    sessionHoldStore.setState({ holds: [] })
    sessionStore.setState({ phase: "loading" })
}
