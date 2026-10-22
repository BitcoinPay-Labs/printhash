/*
 * ログイン中の鍵の、このブラウザの契約の一覧（SPEC §8.5）。鍵が変わったときと、
 * 別のタブが同じ保存先に書いたとき（storage イベント）に読み直す
 */
import type { IndexUpdateResult } from "./contract-index.js"
import { loadMyIndex } from "./contract-index.js"
import type { IndexEntry, IndexReadWarning, IndexWriteWarning } from "./local-index.js"
import { currentLocalIndexKeys } from "./session.js"

export class ContractIndex {
    loading = $state(true)
    entries = $state.raw<ReadonlyArray<IndexEntry>>([])
    warning = $state<IndexReadWarning | IndexWriteWarning | null>(null)
    #gen = 0

    /* 部品の初期化の中で作る。部品が外れたら見張りも止まる */
    constructor() {
        $effect(() => {
            void this.reload()
            const storageKey = currentLocalIndexKeys()?.storageKey
            const onStorage = (e: StorageEvent) => {
                if (e.key === storageKey) void this.reload()
            }
            window.addEventListener("storage", onStorage)
            return () => {
                this.#gen++
                window.removeEventListener("storage", onStorage)
            }
        })
    }

    async reload(): Promise<void> {
        const my = ++this.#gen
        const r = await loadMyIndex()
        if (my !== this.#gen) return
        this.loading = false
        this.entries = r.entries
        this.warning = r.warning
    }

    /* recordStatus や forgetContract の結果を、読み直さずに映す */
    apply(r: IndexUpdateResult): void {
        this.#gen++
        this.loading = false
        this.entries = r.entries
        this.warning = r.warning
    }
}
