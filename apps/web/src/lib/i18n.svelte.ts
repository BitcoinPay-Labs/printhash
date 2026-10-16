import { messages } from "#lib/i18n/messages.js"

export type Locale = "ja" | "en"
export type Messages = (typeof messages)["ja"]
/* 状態のパネルのグループの id */
export type StateGroup = keyof Messages["dev"]["groups"]

const STORAGE_KEY = "printhash.locale"

class I18n {
    locale = $state<Locale>("en")
    t = $derived(messages[this.locale] as Messages)
    /* 日付と数の書式に使う言語タグ */
    tag = $derived(this.locale === "ja" ? "ja-JP" : "en-US")

    /* ブラウザで一度だけ呼び、保存した言語を戻す */
    restore() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY)
            if (saved === "ja" || saved === "en") this.locale = saved
        } catch {
            // 保存できない環境では既定の英語のまま使う
        }
    }

    set(next: Locale) {
        this.locale = next
        try {
            localStorage.setItem(STORAGE_KEY, next)
        } catch {
            // 保存できなくても表示の切り替えは続ける
        }
    }
}

export const i18n = new I18n()
