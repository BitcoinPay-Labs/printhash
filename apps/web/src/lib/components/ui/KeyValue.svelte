<script lang="ts">
    import type { Snippet } from "svelte"

    let { label, children }: { label: string; children: Snippet } = $props()
</script>

<div class="grid gap-1 border-t border-rule py-3 first:border-t-0 sm:grid-cols-[180px_1fr] sm:gap-4">
    <dt class="text-[12.5px] text-ink-3">{label}</dt>
    <dd class="min-w-0 text-[13.5px] text-ink">{@render children()}</dd>
</div>
