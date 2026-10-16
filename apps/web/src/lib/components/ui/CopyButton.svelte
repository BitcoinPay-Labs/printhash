<script lang="ts">
    import Check from "@lucide/svelte/icons/check"
    import Copy from "@lucide/svelte/icons/copy"
    import { i18n } from "#lib/i18n.svelte.js"
    import { textActionClass } from "./styles.js"

    let { value, label, class: className = "" }: { value: string; label?: string; class?: string } = $props()
    let copied = $state(false)

    async function copy() {
        try {
            await navigator.clipboard.writeText(value)
            copied = true
            setTimeout(() => (copied = false), 1600)
        } catch {
            copied = false
        }
    }
</script>

<button type="button" onclick={copy} class="{textActionClass} {className}">
    {#if copied}
        <Check class="size-3.5 text-ok" />{i18n.t.common.copied}
    {:else}
        <Copy class="size-3.5" />{label ?? i18n.t.common.copy}
    {/if}
</button>
