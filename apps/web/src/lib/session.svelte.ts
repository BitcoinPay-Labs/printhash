/*
 * 画面から読むログインの状態。中身は session.ts にあり、ここでは Svelte の反応と鍵の画面の開け閉めだけを足す
 */
import { isCryptoAvailable } from "@printhash/bsc"
import { fromStore } from "svelte/store"
import {
    logout as endSession,
    hydrateSession,
    type SessionKey,
    sessionHoldStore,
    sessionStore,
    syncSessionAcrossTabs,
} from "./session.js"

const state = fromStore(sessionStore)
const holds = fromStore(sessionHoldStore)

class Session {
    /* 安全な接続（HTTPS か localhost）で WebCrypto が使えるか。調べる前は unknown */
    secure = $state<"unknown" | "ok" | "blocked">("unknown")
    keyPanelOpen = $state(false)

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
        return syncSessionAcrossTabs()
    }

    logout(): boolean {
        const done = endSession()
        if (done) this.keyPanelOpen = false
        return done
    }
}

export const session = new Session()
