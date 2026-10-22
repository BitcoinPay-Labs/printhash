<script lang="ts">
    /*
     * PDF と .bsc のダウンロード。未締結の PDF には透かしが入るので、ボタンの文言で区別する。
     * .bsc は持っている人が誰でも中身を読めるため、その 1 行だけを添える
     */
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import type { RenderInput, StatusReport } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { saveContractBsc } from "#lib/contract/downloads.js"
    import type { ContractActions } from "#lib/contract/status.js"
    import type { DownloadMethod } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import PdfDownloadButton from "./PdfDownloadButton.svelte"

    let {
        report,
        actions,
        input,
        screenPdf,
    }: {
        report: StatusReport
        actions: ContractActions
        input: RenderInput | null
        screenPdf: Uint8Array | null
    } = $props()

    const t = $derived(i18n.t)
    const d = $derived(i18n.t.contractPage.downloads)
    const executed = $derived(report.status === "EXECUTED")
    const title = $derived(report.contract?.doc.meta.title ?? "")
    let bscResult = $state<DownloadMethod | null>(null)
</script>

{#if (actions.pdf !== "none" && input) || actions.bsc}
    <section class="{cardClass} p-5 sm:p-6">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h2 class={sectionTitleClass}>{d.title}</h2>
        </div>
        <div class="mt-4 grid gap-3 sm:grid-cols-2">
            {#if actions.pdf !== "none" && input}
                <PdfDownloadButton
                    {input}
                    {title}
                    txid={report.id}
                    {screenPdf}
                    variant={executed ? "primary" : "secondary"}
                    label={executed ? t.download.pdf : d.pdfInvalid}
                />
            {/if}
            {#if actions.bsc}
                <div class="space-y-2">
                    <Button variant="secondary" class="w-full" onclick={async () => (bscResult = await saveContractBsc(report))}
                        ><Download class="size-4" />{t.download.bsc}</Button
                    >
                    {#if bscResult === "failed"}
                        <p class="text-[12px] text-ink" role="alert">{t.download.failed}</p>
                    {/if}
                    <p class="flex gap-2 text-[12px] leading-relaxed text-warn">
                        <Eye class="mt-0.5 size-3.5 shrink-0" />{t.download.bscWarning}
                    </p>
                </div>
            {/if}
        </div>
    </section>
{/if}
