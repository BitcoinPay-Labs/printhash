<script lang="ts">
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { i18n } from "#lib/i18n.svelte.js"

    let { class: className = "" }: { class?: string } = $props()
    let value = $derived(i18n.locale)
</script>

<div class={className}>
    <Segmented
        size="sm"
        label={i18n.t.nav.language}
        bind:value={() => value, (next) => i18n.set(next)}
        options={[
            { value: "en", label: "EN" },
            { value: "ja", label: "JA" },
        ]}
    />
</div>
