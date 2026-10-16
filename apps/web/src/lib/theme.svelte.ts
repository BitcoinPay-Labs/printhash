export type Theme = "system" | "light" | "dark"

const STORAGE_KEY = "printhash.theme"

class ThemeState {
    current = $state<Theme>("system")

    restore() {
        try {
            const saved = localStorage.getItem(STORAGE_KEY)
            if (saved === "light" || saved === "dark") this.current = saved
        } catch {
            // 保存できない環境では OS の設定に従う
        }
    }

    set(next: Theme) {
        this.current = next
        const root = document.documentElement
        if (next === "system") root.removeAttribute("data-theme")
        else root.setAttribute("data-theme", next)
        try {
            if (next === "system") localStorage.removeItem(STORAGE_KEY)
            else localStorage.setItem(STORAGE_KEY, next)
        } catch {
            // 保存できなくても表示の切り替えは続ける
        }
    }
}

export const theme = new ThemeState()
