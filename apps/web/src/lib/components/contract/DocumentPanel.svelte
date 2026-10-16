<script lang="ts">
    /*
     * 契約の本文。文書タブは紙を縦に並べ、未締結のあいだは状態の透かしを重ねる。
     * 全文タブは描画に頼らずにテキストと記入値を読めるようにする。
     */
    import CircleX from "@lucide/svelte/icons/circle-x"
    import Gauge from "@lucide/svelte/icons/gauge"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Play from "@lucide/svelte/icons/play"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import ScanEye from "@lucide/svelte/icons/scan-eye"
    import Square from "@lucide/svelte/icons/square"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { SheetField } from "#lib/mock/data.js"
    import FullText from "./FullText.svelte"

    let {
        title,
        pages,
        fields,
        watermark,
        doc = "ok",
        showSignTarget = false,
    }: {
        title: string
        pages: number
        fields: SheetField[]
        watermark?: string
        doc?: "ok" | "over-budget" | "load-failed"
        showSignTarget?: boolean
    } = $props()

    const t = $derived(i18n.t)
    let tab = $state<"document" | "text">("document")
    /* 重すぎる契約を利用者の指示で描画しているか、途中で止めたか */
    let forced = $state<"idle" | "rendering" | "cancelled">("idle")

    $effect(() => {
        doc
        forced = "idle"
    })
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

    {#if tab === "text"}
        <FullText {fields} />
    {:else if doc === "load-failed"}
        <div class="grid min-h-[320px] place-items-center rounded-lg border border-dashed border-rule-strong bg-sunken/60 p-6 text-center">
            <div class="space-y-4">
                <p class="flex items-center justify-center gap-2 text-[14px] text-danger">
                    <CircleX class="size-4" />{t.pdf.loadFailed}
                </p>
                <Button variant="secondary" size="sm"><RotateCw class="size-4" />{t.common.retry}</Button>
            </div>
        </div>
    {:else if doc === "over-budget" && forced !== "rendering"}
        <div class="grid min-h-[320px] place-items-center rounded-lg border border-dashed border-rule-strong bg-sunken/60 p-6 text-center">
            <div class="max-w-sm space-y-4">
                <Gauge class="mx-auto size-7 text-warn" />
                <p class="text-[14px] font-medium text-ink">
                    {forced === "cancelled" ? t.pdf.renderCancelled : t.pdf.overBudget}
                </p>
                <div class="flex flex-wrap justify-center gap-2">
                    <Button variant="secondary" size="sm" onclick={() => (forced = "rendering")}>
                        <Play class="size-4" />{t.pdf.renderAnyway}
                    </Button>
                    <Button variant="ghost" size="sm" onclick={() => (tab = "text")}>{t.fullText.title}</Button>
                </div>
            </div>
        </div>
    {:else}
        {#if forced === "rendering"}
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-sunken px-3 py-2" role="status">
                <span class="inline-flex items-center gap-2 text-[13px] text-ink-2">
                    <LoaderCircle class="size-4 animate-spin" />{t.pdf.renderingNoLimit}
                </span>
                <Button variant="ghost" size="sm" onclick={() => (forced = "cancelled")}>
                    <Square class="size-3.5" />{t.pdf.cancelRender}
                </Button>
            </div>
        {/if}
        {#if showSignTarget}
            <p class="flex items-center gap-2 text-[13px] text-ink-2">
                <ScanEye class="size-4 shrink-0 text-accent" />{t.contractPage.signTarget}
            </p>
        {/if}
        <ol class="space-y-6">
            {#each Array.from({ length: pages }, (_, index) => index + 1) as page (page)}
                <li class="space-y-2">
                    <PaperSheet {page} {title} {fields} {watermark} />
                    <p class="text-center font-mono text-[11.5px] text-ink-3">{t.pdf.page(page, pages)}</p>
                </li>
            {/each}
        </ol>
    {/if}
</section>
