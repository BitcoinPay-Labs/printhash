<script lang="ts">
    /* 紙の下に置くページ送り。前と次のボタンの間に「i / n ページ」を出す */
    import ChevronLeft from "@lucide/svelte/icons/chevron-left"
    import ChevronRight from "@lucide/svelte/icons/chevron-right"
    import { i18n } from "#lib/i18n.svelte.js"

    let { page = $bindable(1), total }: { page?: number; total: number } = $props()

    const button =
        "grid size-8 place-items-center rounded-sm border border-rule-strong bg-surface text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-40 disabled:pointer-events-none"
</script>

<div class="flex items-center justify-center gap-3">
    <button
        type="button"
        class={button}
        aria-label={i18n.t.pdf.prev}
        disabled={page <= 1}
        onclick={() => (page = Math.max(1, page - 1))}
    >
        <ChevronLeft class="size-4" />
    </button>
    <p class="min-w-[7em] text-center font-mono text-[12px] text-ink-2" aria-live="polite">{i18n.t.pdf.page(page, total)}</p>
    <button
        type="button"
        class={button}
        aria-label={i18n.t.pdf.next}
        disabled={page >= total}
        onclick={() => (page = Math.min(total, page + 1))}
    >
        <ChevronRight class="size-4" />
    </button>
</div>
