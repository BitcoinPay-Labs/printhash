<script lang="ts">
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import BscCard from "#lib/components/dashboard/BscCard.svelte"
    import ContractLedger from "#lib/components/dashboard/ContractLedger.svelte"
    import OpenByAddress from "#lib/components/dashboard/OpenByAddress.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { refreshMyContracts } from "#lib/bulk-refresh.js"
    import { crossCheckFn, relayClient } from "#lib/chain-clients.js"
    import { NETWORK } from "#lib/config.js"
    import { forgetContract } from "#lib/contract-index.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { ContractIndex } from "#lib/index.svelte.js"
    import { relay } from "#lib/relay.svelte.js"
    import { captureSession, isSessionCurrent } from "#lib/session.js"
    import { session } from "#lib/session.svelte.js"

    const d = $derived(i18n.t.dashboard)
    const index = new ContractIndex()

    let progress = $state<{ done: number; total: number } | null>(null)
    let summary = $state<{ updated: number; skipped: number; failed: number } | null>(null)
    let stop = false
    let mounted = true

    /* ページを離れたら一括更新を止める（新しい項目を始めない） */
    $effect(() => () => {
        mounted = false
        stop = true
    })

    async function refreshAll() {
        // 押したセッションに縛る。ログアウトしたら読まず、復号せず、書かない
        const cap = captureSession()
        const key = session.key
        if (cap === null || key === null) return
        const live = () => mounted && isSessionCurrent(cap)
        stop = false
        summary = null
        progress = { done: 0, total: 0 }
        const result = await refreshMyContracts(index.entries, {
            session: cap,
            priv: key.priv,
            chain: relayClient(),
            network: NETWORK,
            crossCheck: crossCheckFn(),
            stopped: () => stop || !mounted,
            onProgress: (done, total) => {
                if (live()) progress = { done, total }
            },
        })
        if (!live()) return
        progress = null
        summary = { updated: result.updated, skipped: result.skipped, failed: result.failed }
        if (result.last !== null && result.last.warning !== "SESSION_ENDED") index.apply(result.last)
        else await index.reload()
    }

    async function forget(txid: string) {
        index.apply(await forgetContract(txid))
    }
</script>

{#if index.warning}
    <div class="mt-6">
        <Notice tone={index.warning === "UNREADABLE" ? "danger" : "warn"} icon={TriangleAlert}>
            {d.indexWarnings[index.warning]}
        </Notice>
    </div>
{/if}

<div class="mt-8 space-y-4">
    <ContractLedger
        items={index.entries}
        loading={index.loading}
        {progress}
        {summary}
        canCreate={relay.writesEnabled}
        onrefresh={refreshAll}
        onstop={() => (stop = true)}
        onforget={forget}
    />
    <aside class="space-y-4">
        <OpenByAddress />
        <BscCard onrecorded={(r) => index.apply(r)} />
    </aside>
</div>
