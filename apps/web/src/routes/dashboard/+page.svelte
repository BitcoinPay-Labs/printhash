<script lang="ts">
    import Ban from "@lucide/svelte/icons/ban"
    import CloudOff from "@lucide/svelte/icons/cloud-off"
    import Plus from "@lucide/svelte/icons/plus"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { page } from "$app/state"
    import BscCard from "#lib/components/dashboard/BscCard.svelte"
    import ContractLedger from "#lib/components/dashboard/ContractLedger.svelte"
    import {
        type BscView,
        bscFileName,
        type DashboardState,
        type RefreshView,
        warningByState,
    } from "#lib/components/dashboard/mock.js"
    import OpenByAddress from "#lib/components/dashboard/OpenByAddress.svelte"
    import StatePicker from "#lib/components/dev/StatePicker.svelte"
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { contracts } from "#lib/mock/data.js"

    const states: { value: DashboardState; label: string; group?: string }[] = [
        { value: "normal", label: "通常（一覧あり）", group: "一覧" },
        { value: "empty", label: "空", group: "一覧" },
        { value: "refreshing", label: "更新中", group: "一覧" },
        { value: "refresh-done", label: "更新完了", group: "一覧" },
        { value: "warn-unreadable", label: "UNREADABLE", group: "一覧の警告" },
        { value: "warn-invalid-entries", label: "INVALID_ENTRIES", group: "一覧の警告" },
        { value: "warn-storage", label: "STORAGE_UNAVAILABLE", group: "一覧の警告" },
        { value: "warn-quota-trimmed", label: "QUOTA_TRIMMED", group: "一覧の警告" },
        { value: "warn-quota", label: "QUOTA", group: "一覧の警告" },
        { value: "warn-session-ended", label: "SESSION_ENDED", group: "一覧の警告" },
        { value: "bsc-opening", label: "検証中", group: ".bsc ファイル" },
        { value: "bsc-confirmed", label: "結果（確認済み）", group: ".bsc ファイル" },
        { value: "bsc-mismatch", label: "結果（不一致エラー）", group: ".bsc ファイル" },
        { value: "bsc-too-large", label: "大きすぎる", group: ".bsc ファイル" },
        { value: "relay-down", label: "リレー接続不可", group: "リレー" },
        { value: "woc-fallback", label: "WhatsOnChain 代替", group: "リレー" },
    ]

    const d = $derived(i18n.t.dashboard)
    const r = $derived(i18n.t.relay)
    const current = $derived((page.url.searchParams.get("state") ?? "normal") as DashboardState)

    /* 鍵を復号できなかったときは一覧を空として扱う。現行サイトの振る舞いに合わせる */
    const startsEmpty = $derived(current === "empty" || current === "warn-unreadable")
    const warning = $derived(warningByState[current])
    const relayDown = $derived(current === "relay-down")
    const wocFallback = $derived(current === "woc-fallback")
    const canWrite = $derived(!relayDown && !wocFallback)

    let items = $state(contracts)
    let refresh = $state<RefreshView>({ kind: "idle" })
    let bsc = $state<BscView>({ kind: "idle" })

    /* 状態を切り替えたら、手で触って変わった表示もその状態の初期値に戻す */
    $effect(() => {
        items = startsEmpty ? [] : [...contracts]
        refresh =
            current === "refreshing"
                ? { kind: "running", done: 2 }
                : current === "refresh-done"
                  ? { kind: "done" }
                  : { kind: "idle" }
        bsc =
            current === "bsc-opening"
                ? { kind: "opening", fileName: bscFileName }
                : current === "bsc-confirmed"
                  ? { kind: "confirmed", fileName: bscFileName }
                  : current === "bsc-mismatch"
                    ? { kind: "mismatch", fileName: bscFileName }
                    : current === "bsc-too-large"
                      ? { kind: "tooLarge" }
                      : { kind: "idle" }
    })

    function forget(txid: string) {
        items = items.filter((item) => item.txid !== txid)
    }
</script>

<svelte:head>
    <title>{d.title} · PrintHash</title>
</svelte:head>

<RequireKey>
    <div class="mx-auto max-w-5xl px-4 pt-10 pb-24 sm:px-8 sm:pt-14">
        <header class="dash-rule flex flex-col gap-4 border-b pb-8 sm:flex-row sm:items-end sm:justify-between">
            <h1 class={pageTitleClass}>{d.title}</h1>
            <div class="shrink-0">
                {#if canWrite}
                    <Button href="/new" variant="primary"><Plus class="size-4" />{i18n.t.newContract.upload.choose}</Button>
                {:else}
                    <!-- リレーが使えない間は作成できないので、押せないことと理由を並べて見せる -->
                    <Button variant="primary" disabled aria-describedby="new-disabled-reason">
                        <Plus class="size-4" />{i18n.t.newContract.upload.choose}
                    </Button>
                    <p id="new-disabled-reason" class="mt-1.5 flex items-center gap-1 text-[12px] text-ink-3 sm:justify-end">
                        <Ban class="size-3" />{r.writesDisabled}
                    </p>
                {/if}
            </div>
        </header>

        {#if relayDown || wocFallback || warning}
            <div class="mt-6 space-y-3">
                {#if relayDown}
                    <Notice tone="danger" icon={CloudOff} title={r.unreachable} />
                {:else if wocFallback}
                    <Notice tone="warn" icon={CloudOff} title={r.wocFallback} />
                {/if}
                {#if warning}
                    <Notice tone={warning === "UNREADABLE" ? "danger" : "warn"} icon={TriangleAlert}>
                        {d.indexWarnings[warning]}
                    </Notice>
                {/if}
            </div>
        {/if}

        <div class="mt-8 space-y-4">
            <ContractLedger {items} bind:refresh canCreate={canWrite} onforget={forget} />
            <aside class="grid items-start gap-4 md:grid-cols-2">
                <OpenByAddress />
                <BscCard bind:view={bsc} />
            </aside>
        </div>
    </div>
</RequireKey>

<StatePicker {states} />
