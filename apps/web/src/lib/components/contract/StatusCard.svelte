<script lang="ts">
    /*
     * 契約の状態カード。状態、確定度、自分の役割を並べ、締結した契約には朱の印を押す。
     * 状態の意味はバッジが伝えるので、説明の文は置かない。
     */
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RefreshCw from "@lucide/svelte/icons/refresh-cw"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Badge from "#lib/components/ui/Badge.svelte"
    import { cardClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { finalityOf, type Scenario } from "./mock.js"
    import SealStamp from "./SealStamp.svelte"

    let {
        scenario,
        refreshFailed = false,
        updating = false,
        checkedAt,
        onrefresh,
    }: {
        scenario: Scenario
        refreshFailed?: boolean
        updating?: boolean
        checkedAt: string
        onrefresh?: () => void
    } = $props()

    const t = $derived(i18n.t)
    const finality = $derived(finalityOf(scenario))
    const finalityTone = $derived(finality === "final" ? "ok" : finality === "1conf" ? "info" : "neutral")
    const executed = $derived(scenario.status === "EXECUTED")
    const sealDate = $derived(
        scenario.response ? scenario.response.signedAt.slice(0, 10).replaceAll("-", ".") : "",
    )
    const checkedTime = $derived(
        new Intl.DateTimeFormat(i18n.locale === "ja" ? "ja-JP" : "en-US", {
            timeStyle: "medium",
            timeZone: "Asia/Tokyo",
        }).format(new Date(checkedAt)),
    )
</script>

<section class="{cardClass} relative overflow-hidden" aria-label={t.status.labels[scenario.status]}>
    {#if executed}
        <!-- 締結の印。紙に押した朱肉のように、カードの右上に少しはみ出して押す -->
        <SealStamp label={t.renderMode.EXECUTED} date={sealDate} class="absolute -top-1 right-3" />
    {/if}
    <div class="space-y-4 p-5 {executed ? 'pr-28' : ''}">
        <StatusBadge status={scenario.status} class="text-[13px]" />
        <p class="text-[13.5px] text-ink-2">{t.contractPage.youAre(t.status.role[scenario.role])}</p>
        {#if scenario.response || scenario.status !== "PENDING"}
            <div class="flex flex-wrap items-center gap-2">
                <Badge tone={finalityTone}>{t.status.finality[finality]}</Badge>
                <span class="font-mono text-[12px] text-ink-3">{t.status.confirmations(scenario.confirmations)}</span>
            </div>
        {/if}
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-rule bg-sunken/50 px-5 py-2">
        <span class="text-[12px] text-ink-3" aria-live="polite">
            {#if updating}
                <span class="inline-flex items-center gap-1.5"><LoaderCircle class="size-3.5 animate-spin" />{t.contractPage.updating}</span>
            {:else}
                {t.contractPage.lastChecked(checkedTime)}
            {/if}
        </span>
        <button type="button" class={textActionClass} onclick={onrefresh} disabled={updating}>
            <RefreshCw class="size-3.5" />{i18n.locale === "ja" ? "状態を再確認" : "Recheck status"}
        </button>
    </div>
    {#if refreshFailed}
        <p class="flex gap-2 border-t border-warn/25 bg-warn-soft px-5 py-2.5 text-[12.5px] text-warn" role="status">
            <TriangleAlert class="mt-0.5 size-3.5 shrink-0" />{t.contractPage.refreshFailed}
        </p>
    {/if}
</section>

