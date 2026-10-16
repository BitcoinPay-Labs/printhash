<script lang="ts">
    /*
     * beautifului の節の組み方。番号と見出しを左に置き、下に見本のカードを置く。節どうしは破線で区切る
     */
    import type { Snippet } from "svelte"

    let {
        index,
        title,
        caption,
        children,
        footer,
        class: className = "",
    }: { index: number; title: string; caption?: string; children: Snippet; footer?: Snippet; class?: string } =
        $props()
</script>

<section class="dash-rule border-b py-14 {className}">
    <header class="flex items-baseline gap-3">
        <span class="font-mono text-[11px] text-ink-3 tabular-nums">{String(index).padStart(2, "0")}</span>
        <div>
            <h2 class="text-[13px] font-semibold text-ink">{title}</h2>
            {#if caption}<p class="mt-0.5 text-[12.5px] text-ink-3">{caption}</p>{/if}
        </div>
    </header>
    <div class="relative mt-4 overflow-hidden rounded-lg bg-surface shadow-1">
        <div class="flex min-h-[300px] items-center justify-center px-6 py-12">{@render children()}</div>
        {#if footer}<div class="flex justify-center pb-4">{@render footer()}</div>{/if}
    </div>
</section>
