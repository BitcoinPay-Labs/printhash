<script lang="ts">
    import { copyText } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { value, class: className = "" }: { value: string; class?: string } = $props()
    let status = $state<"idle" | "copied" | "failed">("idle")
    const shortKey = $derived(`${value.slice(0, 4)} ${value.slice(-4)}`)

    $effect(() => {
        if (status === "idle") return
        const timer = setTimeout(() => (status = "idle"), 1600)
        return () => clearTimeout(timer)
    })

    async function copy() {
        status = (await copyText(value)) ? "copied" : "failed"
    }
</script>

<button
    type="button"
    onclick={copy}
    aria-label={i18n.t.nav.copyPublicKey}
    title={value}
    class="public-key-chip inline-flex h-9 items-center gap-2.5 rounded-full px-4 text-[13px] transition-shadow {className}"
>
    <span class="hash">{shortKey}</span>
    <span class="text-[#626c7b]" aria-live="polite">{status === "copied" ? i18n.t.common.copied : status === "failed" ? i18n.t.nav.copyRetry : i18n.t.common.copy}</span>
</button>

<style>
    .public-key-chip {
        background: #eef1f6;
        color: #253040;
        box-shadow: 5px 5px 12px #8d99aa30, -4px -4px 12px #ffffff80;
    }
    .public-key-chip:hover {
        box-shadow: 3px 3px 8px #8d99aa30, -3px -3px 8px #ffffff80;
    }
    .public-key-chip:active {
        box-shadow: inset 2px 2px 5px #8d99aa30, inset -2px -2px 5px #ffffff80;
    }
</style>
