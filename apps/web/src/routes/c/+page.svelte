<script lang="ts">
    /*
     * 契約ページ。/c#<txid> で契約を開き、ハッシュが無ければ契約アドレスの入力を出す。
     * PC では左に紙、右に状態と応答を固定して並べ、スマホでは状態、紙、応答、記録の順に積む。
     * 見た目の確認のため、状態は ?state= で切り替える。
     */
    import { browser } from "$app/env"
    import { page } from "$app/state"
    import ChainRecord from "#lib/components/contract/ChainRecord.svelte"
    import ConfirmDialog from "#lib/components/contract/ConfirmDialog.svelte"
    import DocumentPanel from "#lib/components/contract/DocumentPanel.svelte"
    import DownloadsCard from "#lib/components/contract/DownloadsCard.svelte"
    import FailureView from "#lib/components/contract/FailureView.svelte"
    import LoadingView from "#lib/components/contract/LoadingView.svelte"
    import {
        contractFields,
        type DialogKind,
        filledValues,
        hasResponsePanel,
        isPreset,
        mockTxid,
        type NoticeKind,
        type Preset,
        type PresetKey,
        pickerStates,
        presets,
        type Scenario,
        scenarios,
    } from "#lib/components/contract/mock.js"
    import OpenForm from "#lib/components/contract/OpenForm.svelte"
    import OriginalCheck from "#lib/components/contract/OriginalCheck.svelte"
    import PartiesCard from "#lib/components/contract/PartiesCard.svelte"
    import ResponsePanel from "#lib/components/contract/ResponsePanel.svelte"
    import StatusCard from "#lib/components/contract/StatusCard.svelte"
    import StatePicker from "#lib/components/dev/StatePicker.svelte"
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { eyebrowClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type SheetField, sampleDocument } from "#lib/mock/data.js"

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)

    /* SvelteKit の遷移では hashchange が起きないので、page.url と hashchange の両方から読む */
    let windowHash = $state("")
    $effect(() => {
        const read = () => (windowHash = decodeURIComponent(window.location.hash.slice(1)))
        read()
        window.addEventListener("hashchange", read)
        return () => window.removeEventListener("hashchange", read)
    })
    const hash = $derived(browser ? decodeURIComponent(page.url.hash.slice(1)) || windowHash : "")
    const validHash = $derived(/^[0-9a-f]{64}$/i.test(hash))
    const txid = $derived(validHash ? hash.toLowerCase() : mockTxid)

    const stateParam = $derived(page.url.searchParams.get("state"))
    const presetKey = $derived<PresetKey>(
        isPreset(stateParam) ? stateParam : hash === "" ? "open" : validHash ? "cp-pending" : "f-bad-id",
    )
    const preset = $derived<Preset>(presets[presetKey])

    /* 画面の中で操作した結果。状態を切り替えたら捨てる */
    let dialog = $state<DialogKind | null>(null)
    let sending = $state(false)
    let step = $state(0)
    let notice = $state<NoticeKind | undefined>(undefined)
    let override = $state<Partial<Scenario> | null>(null)
    let values = $state<Record<string, string>>({})
    let strokes = $state<Record<string, number>>({})
    let updating = $state(false)
    let checkedAt = $state("2026-10-17T13:42:10+09:00")
    let timers: ReturnType<typeof setTimeout>[] = []

    $effect(() => {
        const current = preset
        for (const timer of timers) clearTimeout(timer)
        timers = []
        dialog = current.kind === "contract" ? (current.dialog ?? null) : null
        sending = current.kind === "contract" && Boolean(current.sending)
        step = 1
        notice = current.kind === "contract" ? current.notice : undefined
        override = null
        values = {}
        strokes = Object.fromEntries(contractFields.map((f) => [f.id, 0]))
    })

    const scenario = $derived.by<Scenario | null>(() => {
        if (preset.kind !== "contract") return null
        const base: Scenario = scenarios[preset.scenario]
        return override ? { ...base, ...override } : base
    })

    const fields = $derived.by<SheetField[]>(() => {
        if (!scenario) return []
        const responding = scenario.role === "counterparty" && scenario.status === "PENDING"
        return contractFields.map((f) => {
            if (f.assignee === "issuer" || scenario.filled) return { ...f, filled: true, value: filledValues[f.id] }
            if (!responding) return f
            const drawn = f.kind === "signature" || f.kind === "stamp"
            const value = values[f.id]?.trim()
            return { ...f, filled: drawn ? (strokes[f.id] ?? 0) > 0 : Boolean(value), value }
        })
    })

    const link = $derived(browser ? `${window.location.origin}/c#${txid}` : `/c#${txid}`)

    function refresh() {
        updating = true
        timers.push(
            setTimeout(() => {
                updating = false
                checkedAt = new Date().toISOString()
            }, 1200),
        )
    }

    /* 送信の流れをモックで進める。確認、送信、再確認の順に段を進め、送信済みの状態に移る */
    function send(reason: string) {
        const kind = dialog
        if (!kind) return
        sending = true
        step = 0
        for (const [index, delay] of [700, 1600, 2400].entries()) {
            timers.push(setTimeout(() => (step = index + 1), delay))
        }
        timers.push(
            setTimeout(() => {
                sending = false
                dialog = null
                notice = "sent"
                override = {
                    status: "SUBMITTED",
                    confirmations: 0,
                    renderMode: "SUBMITTED",
                    filled: kind === "accept",
                    response: {
                        type: kind,
                        by: kind === "cancel" ? "issuer" : "counterparty",
                        signedAt: new Date().toISOString(),
                        reason: reason.trim() || undefined,
                    },
                }
            }, 2900),
        )
    }
</script>

<svelte:head>
    <title>{c.eyebrow} · PrintHash</title>
</svelte:head>

<RequireKey contractNote>
    {#if preset.kind === "open"}
        <OpenForm />
    {:else if preset.kind === "loading"}
        <LoadingView {txid} propagating={preset.propagating} />
    {:else if preset.kind === "failure"}
        <FailureView code={preset.code} {txid} />
    {:else if scenario}
        <div class="mx-auto max-w-5xl px-4 pt-8 pb-24 sm:px-8 lg:pt-12">
            <header class="max-w-3xl">
                <p class={eyebrowClass}>{c.eyebrow}</p>
                <h1 class="{pageTitleClass} mt-2">{sampleDocument.title}</h1>
                <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span class="text-[12px] text-ink-3">{c.address}</span>
                    <HashStrip value={txid} class="min-w-0 text-[12px] text-ink-2" />
                </div>
                <div class="-ml-2 flex flex-wrap gap-1">
                    <CopyButton value={txid} label={c.copyAddress} />
                    <CopyButton value={link} label={c.copyLink} />
                </div>
            </header>

            <div
                class="mt-6 flex flex-col gap-5 lg:mt-8 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,370px)] lg:items-start lg:gap-10"
            >
                <!-- スマホでは両方の列を解いて order で並べ替え、PC では 2 列に戻す -->
                <div class="contents lg:block lg:min-w-0 lg:space-y-8">
                    <div class="order-2">
                        <DocumentPanel
                            title={sampleDocument.title}
                            pages={sampleDocument.pages}
                            {fields}
                            watermark={scenario.renderMode === "EXECUTED" ? undefined : t.renderMode[scenario.renderMode]}
                            doc={preset.doc ?? "ok"}
                            showSignTarget={scenario.role === "counterparty" && scenario.status === "PENDING"}
                        />
                    </div>
                    <div class="order-5"><ChainRecord {scenario} {txid} /></div>
                    <div class="order-6"><DownloadsCard mode={scenario.renderMode} /></div>
                    <div class="order-7"><OriginalCheck preset={preset.original} /></div>
                </div>

                <aside
                    class="contents lg:sticky lg:top-20 lg:-m-1 lg:block lg:max-h-[calc(100dvh-6rem)] lg:space-y-5 lg:overflow-y-auto lg:p-1"
                >
                    <div class="order-1">
                        <StatusCard
                            {scenario}
                            refreshFailed={preset.refreshFailed}
                            {updating}
                            {checkedAt}
                            onrefresh={refresh}
                        />
                    </div>
                    {#if hasResponsePanel(scenario, notice)}
                        <div class="order-3">
                            <ResponsePanel
                                {scenario}
                                {fields}
                                bind:values
                                bind:strokes
                                {notice}
                                onopen={(kind) => (dialog = kind)}
                            />
                        </div>
                    {/if}
                    <div class="order-4"><PartiesCard role={scenario.role} /></div>
                </aside>
            </div>
        </div>

        <ConfirmDialog kind={dialog} {sending} {step} onclose={() => (dialog = null)} onsend={send} />
    {/if}
</RequireKey>

<StatePicker states={pickerStates} title="契約ページ" />
