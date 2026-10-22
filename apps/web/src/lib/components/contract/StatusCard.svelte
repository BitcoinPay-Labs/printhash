<script lang="ts">
    /*
     * 契約の状態カード。状態、確定度、自分の役割を並べる。
     * 状態の意味はバッジが伝えるので、説明の文は置かない。表示の確からしさに関わる警告だけを 1 行ずつ出す
     */
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RefreshCw from "@lucide/svelte/icons/refresh-cw"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import type { StatusReport } from "@printhash/bsc"
    import { statusTone } from "#lib/components/doc/status.js"
    import Badge from "#lib/components/ui/Badge.svelte"
    import { cardClass, textActionClass } from "#lib/components/ui/styles.js"
    import { roleLabel, statusHeadline } from "#lib/contract/status.js"
    import { formatTimeMs } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let {
        report,
        refreshFailed = false,
        updating = false,
        checkedAtMs,
        onrefresh,
    }: {
        report: StatusReport
        refreshFailed?: boolean
        updating?: boolean
        checkedAtMs: number | null
        onrefresh?: () => void
    } = $props()

    const t = $derived(i18n.t)
    const tx2 = $derived(report.tx2)
    const finality = $derived(report.tx2Finality)
    const finalityTone = $derived(finality === "final" ? "ok" : finality === "1conf" ? "info" : "neutral")
    /* 表示の確からしさに関わる警告。WoC に切り替えたことはヘッダーの帯が伝える */
    const warnings = $derived(report.warnings.filter((w) => w.code !== "WOC_FALLBACK"))
</script>

<section class="{cardClass} relative overflow-hidden" aria-label={t.status.labels[report.status]}>
    <div class="space-y-4 p-5">
        <Badge tone={statusTone[report.status]} dot class="text-[13px]">{statusHeadline(t, report)}</Badge>
        {#if report.role !== null}
            <p class="text-[13.5px] text-ink-2">{t.contractPage.youAre(roleLabel(t, report.role))}</p>
        {/if}
        {#if tx2 && finality}
            <div class="flex flex-wrap items-center gap-2">
                <Badge tone={finalityTone}>{t.status.finality[finality]}</Badge>
                {#if tx2.confirmations !== null}
                    <span class="font-mono text-[12px] text-ink-3">{t.status.confirmations(tx2.confirmations)}</span>
                {/if}
            </div>
        {/if}
        {#if warnings.length > 0}
            <ul class="space-y-1.5">
                {#each warnings as warning (warning.code)}
                    <li class="flex gap-2 text-[12.5px] text-ink">
                        <TriangleAlert class="mt-0.5 size-3.5 shrink-0 text-warn" />{t.status.warnings[warning.code]}
                    </li>
                {/each}
            </ul>
        {/if}
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-sunken/50 px-5 py-2">
        <span class="text-[12px] text-ink-3" aria-live="polite">
            {#if updating}
                <span class="inline-flex items-center gap-1.5"><LoaderCircle class="size-3.5 animate-spin" />{t.contractPage.updating}</span>
            {:else if checkedAtMs !== null}
                {t.contractPage.lastChecked(formatTimeMs(checkedAtMs, i18n.tag))}
            {/if}
        </span>
        <button type="button" class={textActionClass} onclick={onrefresh} disabled={updating}>
            <RefreshCw class="size-3.5" />{t.contractPage.recheck}
        </button>
    </div>
    {#if refreshFailed}
        <p class="flex gap-2 border-t border-warn/25 bg-warn-soft px-5 py-2.5 text-[12.5px] text-warn" role="status">
            <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />{t.contractPage.refreshFailed}
        </p>
    {/if}
</section>
