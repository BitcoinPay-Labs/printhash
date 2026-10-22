/* 画面から読む /new の状態。中身は draft-store.ts */
import { Locale as DocLocale } from "@printhash/bsc"
import { fromStore } from "svelte/store"
import { i18n } from "#lib/i18n.svelte.js"
import { newContractStore } from "./draft-store.js"

const state = fromStore(newContractStore)

export const newContract = {
    get state() {
        return state.current
    },
    get draft() {
        return state.current.draft
    },
    /* 証明ページの言語。選んでいなければ画面の言語 */
    get docLocale(): DocLocale {
        return state.current.draft.locale ?? (i18n.locale === "ja" ? DocLocale.Ja : DocLocale.En)
    },
}
