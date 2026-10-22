<script lang="ts">
    /*
     * チェーン上の記録。トランザクションと応答の中身を表で示す。
     * 署名の日時と期限は申告と端末の時刻なので、表示の確からしさに関わる印だけを添える
     */
    import { type ContractPlain, ResponseType, type StatusReport } from "@printhash/bsc"
    import Badge from "#lib/components/ui/Badge.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { inclusionText } from "#lib/contract/status.js"
    import { formatDateTimeSec } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { report, contract, txid }: { report: StatusReport; contract: ContractPlain; txid: string } = $props()

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)
    const meta = $derived(contract.doc.meta)
    /* 応答はチェーンに出たもの（終わった状態）か、送ったばかりのもの（SUBMITTED）だけを見せる */
    const response = $derived(report.response ?? null)
    const responseType = $derived(
        response === null
            ? null
            : response.type === ResponseType.Accept
              ? "accept"
              : response.type === ResponseType.Decline
                ? "decline"
                : "cancel",
    )
    const byDeviceTime = $derived(report.expiryBasis === "device")
    const tx2Info = $derived(report.tx2)
</script>

<section class="{cardClass} p-5 sm:p-6">
    <h2 class={sectionTitleClass}>{c.detailsTitle}</h2>
    <dl class="mt-3">
        <KeyValue label={c.tx1}>
            <HashStrip value={txid} class="text-[12px]" />
            <CopyButton value={txid} class="-ml-2" />
        </KeyValue>
        <KeyValue label={c.tx2}>
            {#if report.txid2}
                <HashStrip value={report.txid2} class="text-[12px]" />
                <CopyButton value={report.txid2} class="-ml-2" />
            {:else}
                <span class="text-ink-3">{t.common.none}</span>
            {/if}
        </KeyValue>
        {#if response && responseType}
            <KeyValue label={c.responseTypeLabel}>{c.responseType[responseType]}</KeyValue>
            <KeyValue label={c.signedAt}>{formatDateTimeSec(response.signedAt, i18n.tag)}</KeyValue>
            {#if response.reason}
                <KeyValue label={c.reason}><span class="break-words whitespace-pre-wrap">{response.reason}</span></KeyValue>
            {/if}
        {/if}
        <KeyValue label={c.expiry}>
            <span class="inline-flex flex-wrap items-center gap-2">
                {meta.expiresAt > 0 ? formatDateTimeSec(meta.expiresAt, i18n.tag) : c.expiryNone}
                {#if byDeviceTime}<Badge tone="warn">{t.status.deviceTime}</Badge>{/if}
            </span>
        </KeyValue>
        <KeyValue label={c.createdAt}>
            {formatDateTimeSec(meta.createdAt, i18n.tag)}
            <span class="ml-1 text-[11px] text-ink-3">{t.common.selfDeclared}</span>
        </KeyValue>
        {#if tx2Info}
            <KeyValue label={t.contractPage.block}>
                {#if tx2Info.inclusion === "FAILED"}
                    <Badge tone="danger">{t.status.inclusion.FAILED}</Badge>
                {:else if tx2Info.inclusion === "RELAY_ONLY"}
                    <span class="inline-flex flex-wrap items-center gap-2">
                        <span class="hash">#{(tx2Info.height ?? 0).toLocaleString()}</span>
                        <Badge tone="warn">{t.status.inclusion.short.RELAY_ONLY}</Badge>
                    </span>
                {:else}
                    <span class={tx2Info.inclusion === null ? "text-ink-3" : ""}>{inclusionText(t, tx2Info)}</span>
                {/if}
            </KeyValue>
        {/if}
        {#if report.invalidResponseSigner}
            <KeyValue label={c.responseTypeLabel}>{t.status.invalidResponseSigner[report.invalidResponseSigner]}</KeyValue>
        {/if}
    </dl>
</section>
