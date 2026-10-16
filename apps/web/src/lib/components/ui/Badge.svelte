<script lang="ts">
    /* 状態の札。BI に従い面は塗らず、印の色だけで状態を示す。文字は K100 */
    import type { Snippet } from "svelte"
    import { type Tone, toneMark } from "./styles.js"

    let {
        tone = "neutral",
        dot = true,
        class: className = "",
        children,
    }: { tone?: Tone; dot?: boolean; class?: string; children: Snippet } = $props()
</script>

<span class="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium leading-5 text-ink {className}">
    {#if dot}
        <span
            class="size-[7px] shrink-0 rounded-full {tone === 'warn' || tone === 'neutral'
                ? 'border border-current bg-transparent'
                : 'bg-current'} {toneMark[tone]}"
            aria-hidden="true"
        ></span>
    {/if}
    {@render children()}
</span>
