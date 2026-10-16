import { type MockKey, myKey } from "#lib/mock/data.js"

/*
 * ログイン中の鍵のモック。本物の鍵は扱わず、どんな入力でも同じモックの鍵でログインした扱いにする。
 * 本物と同じく、このタブの sessionStorage にだけ状態を残す。
 */

const STORAGE_KEY = "printhash.session"

class Session {
    /* ブラウザで状態を読み終えるまで false。サーバーの描画では鍵ゲートを出さない */
    ready = $state(false)
    key = $state<MockKey | null>(null)
    keyPanelOpen = $state(false)

    restore() {
        try {
            if (sessionStorage.getItem(STORAGE_KEY) === "1") this.key = myKey
        } catch {
            // 保存できない環境では毎回ログインする
        }
        this.ready = true
    }

    login() {
        this.key = myKey
        try {
            sessionStorage.setItem(STORAGE_KEY, "1")
        } catch {
            // 保存できなくてもこのページの中ではログインを続ける
        }
    }

    logout() {
        this.key = null
        this.keyPanelOpen = false
        try {
            sessionStorage.removeItem(STORAGE_KEY)
        } catch {
            // 保存できない環境では何もしない
        }
    }
}

export const session = new Session()
