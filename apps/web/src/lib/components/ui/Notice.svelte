<script lang="ts">
    /* 知らせ。BI に従い面は塗らず、枠線と印だけを状態の色にする。文字は K100 */
    import type { Component, Snippet } from "svelte"
    import { type Tone, toneClass, toneMark } from "./styles.js"

    let {
        tone = "info",
        icon: Icon,
        title,
        class: className = "",
        children,
    }: { tone?: Tone; icon?: Component<{ class?: string }>; title?: string; class?: string; children?: Snippet } =
        $props()
</script>

<div class="flex gap-2.5 rounded-lg border px-3.5 py-3 text-[13px] leading-relaxed {toneClass[tone]} {className}">
    {#if Icon}<Icon class="mt-[3px] size-3.5 shrink-0 {toneMark[tone]}" />{/if}
    <div class="min-w-0 space-y-0.5">
        {#if title}<p class="font-semibold">{title}</p>{/if}
        {#if children}<div class="text-ink">{@render children()}</div>{/if}
    </div>
</div>
