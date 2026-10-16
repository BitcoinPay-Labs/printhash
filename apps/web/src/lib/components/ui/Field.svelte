<script lang="ts">
    /* 入力欄の枠。BI に従い、誤りのときは印だけエラーの色にし、文は K100 で書く */
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import type { Snippet } from "svelte"

    let {
        label,
        hint,
        error,
        for: htmlFor,
        class: className = "",
        children,
    }: { label: string; hint?: string; error?: string | null; for?: string; class?: string; children: Snippet } =
        $props()
</script>

<div class="space-y-1.5 {className}">
    <label for={htmlFor} class="block text-[12.5px] font-medium text-ink-2">{label}</label>
    {@render children()}
    {#if error}
        <p class="flex items-start gap-1.5 text-[12px] text-ink" role="alert">
            <CircleAlert class="mt-[2px] size-3.5 shrink-0 text-danger" />{error}
        </p>
    {:else if hint}
        <p class="text-[12px] leading-relaxed text-ink-3">{hint}</p>
    {/if}
</div>
