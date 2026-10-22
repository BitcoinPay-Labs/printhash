<script lang="ts">
    /*
     * 下書きの紙のプレビュー。オンチェーン版は変換した中身を描いた PDF、元の PDF は選んだファイルそのもの。
     * 1 ページずつ見せ、欄を重ねられる
     */
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import type { RenderInput } from "@printhash/bsc"
    import type { Snippet } from "svelte"
    import PdfPages from "#lib/components/doc/PdfPages.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { DraftPdf } from "#lib/new/draft.js"
    import { RenderedContract, renderErrorText } from "#lib/rendered.svelte.js"
    import PagePager from "./PagePager.svelte"

    let {
        pdf,
        input,
        mode = "onchain",
        page = $bindable(1),
        overlay,
        onplace,
    }: {
        pdf: DraftPdf
        input: RenderInput
        mode?: "onchain" | "original"
        page?: number
        overlay?: Snippet<[number]>
        onplace?: (page: number, xPct: number, yPct: number) => void
    } = $props()

    const rendered = new RenderedContract(() => input)
    const total = $derived(pdf.pages.length)
    const bytes = $derived(mode === "onchain" ? rendered.pdf : pdf.bytes)

    $effect(() => {
        if (page > total) page = Math.max(1, total)
    })
</script>

<div class="space-y-3">
    <div class="rounded-lg bg-sunken p-3 sm:p-8">
        <div class="mx-auto max-w-[560px]">
            {#if bytes}
                <PdfPages {bytes} only={page} {overlay} {onplace} />
            {:else if rendered.stage === "error" && rendered.error}
                <p class="grid min-h-[320px] place-items-center text-[13px] text-ink">{renderErrorText(i18n.t, rendered.error)}</p>
            {:else if rendered.stage === "over-budget"}
                <p class="grid min-h-[320px] place-items-center text-[13px] text-ink">{i18n.t.pdf.overBudget}</p>
            {:else}
                <p class="flex min-h-[320px] items-center justify-center gap-2 text-[13px] text-ink-3" role="status">
                    <LoaderCircle class="size-4 animate-spin" />{rendered.stage === "font"
                        ? i18n.t.pdf.stages.font
                        : i18n.t.pdf.stages.render}
                </p>
            {/if}
        </div>
    </div>
    {#if total > 1}<PagePager bind:page {total} />{/if}
</div>
