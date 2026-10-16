<script lang="ts">
    /*
     * チェーン上の記録。トランザクションと応答の中身を表で示す。
     * 警告は、表示している状態の確からしさに関わるものだけを出す。
     */
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import Badge from "#lib/components/ui/Badge.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { sampleDocument } from "#lib/mock/data.js"
    import { formatDateTime, mockResponseTxid, type Scenario, type WarningKey } from "./mock.js"

    let { scenario, txid }: { scenario: Scenario; txid: string } = $props()

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)
    const none = $derived(t.common.none)
    const shown: WarningKey[] = ["TX_STATUS_UNAVAILABLE", "PROOF_UNAVAILABLE", "INCLUSION_FAILED"]
    const warnings = $derived(scenario.warnings.filter((w) => shown.includes(w)))
    const byDeviceTime = $derived(scenario.warnings.includes("EXPIRY_BY_DEVICE_TIME"))
</script>

<section class="{cardClass} p-5 sm:p-6">
    <h2 class={sectionTitleClass}>{c.detailsTitle}</h2>
    {#if warnings.length > 0}
        <ul class="mt-3 space-y-1.5">
            {#each warnings as warning (warning)}
                <li class="flex gap-2 text-[13px] text-warn">
                    <TriangleAlert class="mt-0.5 size-4 shrink-0" />{t.status.warnings[warning]}
                </li>
            {/each}
        </ul>
    {/if}
    <dl class="mt-3">
        <KeyValue label={c.tx1}>
            <HashStrip value={txid} class="text-[12px]" />
            <CopyButton value={txid} class="-ml-2" />
        </KeyValue>
        <KeyValue label={c.tx2}>
            {#if scenario.response}
                <HashStrip value={mockResponseTxid} class="text-[12px]" />
                <CopyButton value={mockResponseTxid} class="-ml-2" />
            {:else}
                <span class="text-ink-3">{none}</span>
            {/if}
        </KeyValue>
        {#if scenario.response}
            <KeyValue label={c.responseTypeLabel}>{c.responseType[scenario.response.type]}</KeyValue>
            <KeyValue label={c.signedAt}>{formatDateTime(scenario.response.signedAt, i18n.locale)}</KeyValue>
            {#if scenario.response.reason}
                <KeyValue label={c.reason}>{scenario.response.reason}</KeyValue>
            {/if}
        {/if}
        <KeyValue label={c.expiry}>
            <span class="inline-flex flex-wrap items-center gap-2">
                {formatDateTime(`${sampleDocument.expiry}T23:59:00+09:00`, i18n.locale)}
                {#if byDeviceTime}<Badge tone="warn">{t.status.deviceTime}</Badge>{/if}
            </span>
        </KeyValue>
        <KeyValue label={c.createdAt}>{formatDateTime(sampleDocument.createdAt, i18n.locale)}</KeyValue>
        <KeyValue label={i18n.locale === "ja" ? "ブロック" : "Block"}>
            {#if scenario.inclusion === "unknown"}
                <span class="text-ink-3">{t.status.inclusion.unknown}</span>
            {:else if scenario.inclusion === "FAILED"}
                <Badge tone="danger">{t.status.inclusion.FAILED}</Badge>
            {:else}
                <span class="inline-flex flex-wrap items-center gap-2">
                    <span class="hash">#{(scenario.block ?? 0).toLocaleString()}</span>
                    {#if scenario.inclusion === "RELAY_ONLY"}
                        <Badge tone="warn">{t.status.inclusion.short.RELAY_ONLY}</Badge>
                    {/if}
                </span>
            {/if}
        </KeyValue>
    </dl>
</section>
