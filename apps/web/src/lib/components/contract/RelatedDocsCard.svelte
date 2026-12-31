<script lang="ts">
    /*
     * 締結済み契約の請求書・領収書 PDF をオフチェーンでワンタップ生成・保存する。
     * オンチェーンの契約本文から業務内容と金額を復元し、支払い完了時に領収書を発行する
     */
    import CheckCircle2 from "@lucide/svelte/icons/check-circle-2"
    import ChevronDown from "@lucide/svelte/icons/chevron-down"
    import ChevronUp from "@lucide/svelte/icons/chevron-up"
    import FileSpreadsheet from "@lucide/svelte/icons/file-spreadsheet"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import ReceiptText from "@lucide/svelte/icons/receipt-text"
    import { type ContractPlain, extractCommercialTermsFromDoc, formatYen, type StatusReport } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import { cardClass, inputClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { getBundledFont } from "#lib/contract-render.js"
    import { contractFileName, downloadBytes, MIME_PDF } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let {
        report,
        contract,
        paidAt = null,
        onmarkpaid,
    }: {
        report: StatusReport
        contract: ContractPlain
        paidAt?: string | null
        onmarkpaid?: (date: string) => Promise<void> | void
    } = $props()

    const rd = $derived(i18n.t.contractPage.relatedDocs)
    const terms = $derived(extractCommercialTermsFromDoc(contract.doc))

    function todayIso(): string {
        const d = new Date()
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    }

    let showDetails = $state(false)
    let amountInput = $state("")
    let paymentDueInput = $state("")
    let bankInfoInput = $state("")
    let paidDateInput = $state(todayIso())
    let localPaidAt = $state<string | null>(null)
    let busy = $state<"invoice" | "receipt" | null>(null)
    let error = $state(false)

    $effect(() => {
        if (amountInput === "" && terms.amountYen !== null) amountInput = String(terms.amountYen)
        if (paymentDueInput === "") paymentDueInput = terms.locale === 1 ? "納品月の翌月末日" : "End of next month"
    })

    const effectivePaidAt = $derived(localPaidAt ?? paidAt)
    const resolvedAmount = $derived.by(() => {
        const n = Number(amountInput.replace(/[^\d]/g, ""))
        return Number.isFinite(n) && n > 0 ? n : (terms.amountYen ?? 0)
    })

    async function saveInvoice() {
        if (busy !== null || report.id === null) return
        busy = "invoice"
        error = false
        try {
            const [{ renderInvoicePdf }, font] = await Promise.all([import("@printhash/pdf"), getBundledFont()])
            const bytes = await renderInvoicePdf(
                {
                    title: terms.title,
                    workDescription: terms.workDescription,
                    amountYen: resolvedAmount,
                    taxMode: terms.taxMode,
                    issuerName: terms.issuerName,
                    counterpartyName: terms.counterpartyName,
                    issueDate: todayIso(),
                    paymentDue: paymentDueInput.trim() || (terms.locale === 1 ? "納品月の翌月末日" : "End of next month"),
                    bankInfo: bankInfoInput.trim() || undefined,
                    txid1: report.id,
                    txid2: report.txid2 ?? null,
                    locale: terms.locale,
                },
                font,
            )
            await downloadBytes(bytes, contractFileName(`${terms.title}-invoice`, report.id, "pdf"), MIME_PDF)
        } catch {
            error = true
        } finally {
            busy = null
        }
    }

    async function issueReceipt() {
        if (busy !== null || report.id === null) return
        busy = "receipt"
        error = false
        const date = effectivePaidAt ?? (paidDateInput || todayIso())
        try {
            const [{ renderReceiptPdf }, font] = await Promise.all([import("@printhash/pdf"), getBundledFont()])
            const bytes = await renderReceiptPdf(
                {
                    title: terms.title,
                    workDescription: terms.workDescription,
                    amountYen: resolvedAmount,
                    taxMode: terms.taxMode,
                    issuerName: terms.issuerName,
                    counterpartyName: terms.counterpartyName,
                    paidDate: date,
                    paymentMethod: terms.paymentMethod,
                    txid1: report.id,
                    txid2: report.txid2 ?? null,
                    locale: terms.locale,
                },
                font,
            )
            if (effectivePaidAt === null) {
                localPaidAt = date
                await onmarkpaid?.(date)
            }
            await downloadBytes(bytes, contractFileName(`${terms.title}-receipt`, report.id, "pdf"), MIME_PDF)
        } catch {
            error = true
        } finally {
            busy = null
        }
    }
</script>

{#if report.status === "EXECUTED"}
    <section class="{cardClass} space-y-4 p-5 sm:p-6">
        <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class={sectionTitleClass}>{rd.title}</h2>
            <div class="flex items-center gap-3">
                {#if resolvedAmount > 0}
                    <span class="font-mono text-[13px] font-medium text-ink">{formatYen(resolvedAmount, terms.locale)}</span>
                {/if}
                <button type="button" class={textActionClass} onclick={() => (showDetails = !showDetails)}>
                    {#if showDetails}<ChevronUp class="size-3.5" />{:else}<ChevronDown class="size-3.5" />{/if}
                    {rd.optionsToggle}
                </button>
            </div>
        </div>

        {#if showDetails}
            <div class="grid gap-3 rounded-md bg-sunken/50 p-3.5 sm:grid-cols-2">
                <Field label={rd.amountLabel} for="related-amount">
                    <input id="related-amount" inputmode="numeric" class={inputClass} bind:value={amountInput} />
                </Field>
                <Field label={rd.paymentDueLabel} for="related-paydue">
                    <input id="related-paydue" class={inputClass} bind:value={paymentDueInput} />
                </Field>
                <div class="sm:col-span-2">
                    <Field label={rd.bankLabel} for="related-bank">
                        <input id="related-bank" class={inputClass} placeholder={rd.bankPlaceholder} bind:value={bankInfoInput} />
                    </Field>
                </div>
                {#if !effectivePaidAt}
                    <Field label={rd.paidDateLabel} for="related-paid-date">
                        <input id="related-paid-date" type="date" class={inputClass} bind:value={paidDateInput} />
                    </Field>
                {/if}
            </div>
        {/if}

        <div class="grid gap-3 sm:grid-cols-2">
            <Button variant="secondary" class="w-full" disabled={busy !== null} onclick={() => void saveInvoice()}>
                {#if busy === "invoice"}
                    <LoaderCircle class="size-4 animate-spin" />{rd.generating}
                {:else}
                    <FileSpreadsheet class="size-4" />{rd.downloadInvoice}
                {/if}
            </Button>

            <div class="space-y-2">
                <Button
                    variant={effectivePaidAt ? "secondary" : "primary"}
                    class="w-full"
                    disabled={busy !== null}
                    onclick={() => void issueReceipt()}
                >
                    {#if busy === "receipt"}
                        <LoaderCircle class="size-4 animate-spin" />{rd.generating}
                    {:else}
                        <ReceiptText class="size-4" />{effectivePaidAt ? rd.downloadReceipt : rd.markPaidAndReceipt}
                    {/if}
                </Button>
                {#if effectivePaidAt}
                    <p class="flex items-center gap-1.5 text-[12px] text-ok">
                        <CheckCircle2 class="size-3.5 shrink-0" />{rd.paidBadge(effectivePaidAt)}
                    </p>
                {/if}
            </div>
        </div>

        {#if error}
            <p class="text-[12px] text-danger" role="alert">{rd.failed}</p>
        {/if}
    </section>
{/if}
