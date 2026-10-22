<script lang="ts">
    /*
     * 契約の本文。文書タブは描いた PDF の紙を縦に並べ、全文タブは描画に頼らずにテキストと記入値を読めるようにする。
     * 重すぎる契約は自動では描かず、それでも描くか全文を読むかを選ばせる（SPEC §10）
     */
    import CircleX from "@lucide/svelte/icons/circle-x"
    import Gauge from "@lucide/svelte/icons/gauge"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Play from "@lucide/svelte/icons/play"
    import ScanEye from "@lucide/svelte/icons/scan-eye"
    import Square from "@lucide/svelte/icons/square"
    import type { Doc, Fill, RenderInput } from "@printhash/bsc"
    import PdfPages from "#lib/components/doc/PdfPages.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type RenderedContract, renderErrorText } from "#lib/rendered.svelte.js"
    import FullText from "./FullText.svelte"

    let {
        doc,
        counterpartyFills = [],
        input,
        rendered,
        showSignTarget = false,
    }: {
        doc: Pick<Doc, "pages" | "text" | "fields" | "fills">
        counterpartyFills?: ReadonlyArray<Fill>
        input: RenderInput | null
        rendered: RenderedContract
        showSignTarget?: boolean
    } = $props()

    const t = $derived(i18n.t)
    let tab = $state<"document" | "text">("document")
</script>

<section aria-label={t.contractPage.docTabs} class="space-y-4">
    <div class="max-w-xs">
        <Segmented
            bind:value={tab}
            label={t.contractPage.docTabs}
            size="sm"
            options={[
                { value: "document", label: t.contractPage.tabDocument },
                { value: "text", label: t.fullText.title },
            ]}
        />
    </div>

    {#if tab === "text" || input === null}
        <FullText {doc} {counterpartyFills} />
    {:else if rendered.stage === "error" && rendered.error}
        <div class="grid min-h-[320px] place-items-center rounded-lg border border-dashed border-rule-strong bg-sunken/60 p-6 text-center">
            <div class="max-w-sm space-y-4">
                <p class="flex items-center justify-center gap-2 text-[14px] text-ink">
                    <CircleX class="size-4 shrink-0 text-danger" />{renderErrorText(t, rendered.error)}
                </p>
                <div class="flex flex-wrap justify-center gap-2">
                    {#if rendered.error.kind === "render-timeout" || rendered.error.kind === "cancelled"}
                        <Button variant="secondary" size="sm" onclick={() => rendered.renderAnyway(input)}>
                            <Play class="size-4" />{t.pdf.renderAnyway}
                        </Button>
                    {/if}
                    <Button variant="ghost" size="sm" onclick={() => (tab = "text")}>{t.fullText.title}</Button>
                </div>
            </div>
        </div>
    {:else if rendered.stage === "over-budget"}
        <div class="grid min-h-[320px] place-items-center rounded-lg border border-dashed border-rule-strong bg-sunken/60 p-6 text-center">
            <div class="max-w-sm space-y-4">
                <Gauge class="mx-auto size-7 text-warn" />
                <p class="text-[14px] font-medium text-ink">{t.pdf.overBudget}</p>
                <div class="flex flex-wrap justify-center gap-2">
                    <Button variant="secondary" size="sm" onclick={() => rendered.renderAnyway(input)}>
                        <Play class="size-4" />{t.pdf.renderAnyway}
                    </Button>
                    <Button variant="ghost" size="sm" onclick={() => (tab = "text")}>{t.fullText.title}</Button>
                </div>
            </div>
        </div>
    {:else if rendered.pdf === null}
        {#if rendered.forcedRunning}
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-sunken px-3 py-2" role="status">
                <span class="inline-flex items-center gap-2 text-[13px] text-ink-2">
                    <LoaderCircle class="size-4 animate-spin" />{t.pdf.renderingNoLimit}
                </span>
                <Button variant="ghost" size="sm" onclick={() => rendered.cancel()}>
                    <Square class="size-3.5" />{t.pdf.cancelRender}
                </Button>
            </div>
        {/if}
        <p
            class="flex min-h-[320px] items-center justify-center gap-2 rounded-lg border border-dashed border-rule-strong text-[13px] text-ink-3"
            role="status"
        >
            <LoaderCircle class="size-4 animate-spin" />{rendered.stage === "font" ? t.pdf.stages.font : t.pdf.stages.render}
        </p>
    {:else}
        {#if showSignTarget}
            <p class="flex items-center gap-2 text-[13px] text-ink-2">
                <ScanEye class="size-4 shrink-0 text-accent" />{t.contractPage.signTarget}
            </p>
        {/if}
        <PdfPages bytes={rendered.pdf} />
    {/if}
</section>
