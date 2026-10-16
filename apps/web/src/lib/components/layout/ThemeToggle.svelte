<script lang="ts">
    /* beautifului のピル型の切り替え。押すまでは OS の設定に従い、押したら明暗を固定する */
    import Moon from "@lucide/svelte/icons/moon"
    import Sun from "@lucide/svelte/icons/sun"
    import { onMount } from "svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { theme } from "#lib/theme.svelte.js"

    let systemDark = $state(false)
    onMount(() => {
        const media = window.matchMedia("(prefers-color-scheme: dark)")
        systemDark = media.matches
        const update = (event: MediaQueryListEvent) => (systemDark = event.matches)
        media.addEventListener("change", update)
        return () => media.removeEventListener("change", update)
    })
    const dark = $derived(theme.current === "dark" || (theme.current === "system" && systemDark))
</script>

<div class="relative inline-flex h-8 items-center rounded-full bg-sunken p-0.5" role="group" aria-label={i18n.locale === "ja" ? "表示" : "Appearance"}>
    <span
        class="absolute inset-y-0.5 left-0.5 w-7 rounded-full bg-raised shadow-1 transition-transform duration-200 {dark
            ? 'translate-x-7'
            : ''}"
        aria-hidden="true"
    ></span>
    <button
        type="button"
        aria-label={i18n.locale === "ja" ? "ライト" : "Light"}
        aria-pressed={!dark}
        onclick={() => theme.set("light")}
        class="relative z-10 grid size-7 place-items-center rounded-full transition-colors {dark ? 'text-ink-3' : 'text-ink'}"
    >
        <Sun class="size-3.5" />
    </button>
    <button
        type="button"
        aria-label={i18n.locale === "ja" ? "ダーク" : "Dark"}
        aria-pressed={dark}
        onclick={() => theme.set("dark")}
        class="relative z-10 grid size-7 place-items-center rounded-full transition-colors {dark ? 'text-ink' : 'text-ink-3'}"
    >
        <Moon class="size-3.5" />
    </button>
</div>
