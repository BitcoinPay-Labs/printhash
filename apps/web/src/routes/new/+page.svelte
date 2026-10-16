<script lang="ts">
    /*
     * 新規契約のウィザード。?step=1..6 でステップを、?state= でステップの中の状態を切り替える。
     * 書類を一枚ずつ整えていく流れにするため、上にステップ、中央に紙、下に戻ると次へを置く。
     */
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import { goto } from "$app/navigation"
    import { page } from "$app/state"
    import StatePicker from "#lib/components/dev/StatePicker.svelte"
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import { type StepKey, stepKeys, stepStates } from "#lib/components/new/mock.js"
    import StepDone from "#lib/components/new/StepDone.svelte"
    import StepFields from "#lib/components/new/StepFields.svelte"
    import StepNav from "#lib/components/new/StepNav.svelte"
    import StepParty from "#lib/components/new/StepParty.svelte"
    import StepReview from "#lib/components/new/StepReview.svelte"
    import StepSign from "#lib/components/new/StepSign.svelte"
    import StepUpload from "#lib/components/new/StepUpload.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import { pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    const total = stepKeys.length
    const step = $derived.by(() => {
        const value = Number(page.url.searchParams.get("step") ?? "1")
        return Number.isInteger(value) && value >= 1 && value <= total ? value : 1
    })
    const key = $derived(stepKeys[step - 1] as StepKey)
    const states = $derived(stepStates[key])
    const view = $derived(page.url.searchParams.get("state") ?? states[0]?.value ?? "")
    const n = $derived(i18n.t.newContract)

    let canNext = $state(false)
    let blocker = $state<string | null>(null)

    /* 次へのボタンは、行き先のステップでする作業を動詞で示す */
    const nextLabels: Record<StepKey, { ja: string; en: string } | null> = {
        upload: { ja: "相手を指定する", en: "Choose counterparty" },
        party: { ja: "欄を配置する", en: "Place fields" },
        fields: { ja: "自分の欄を記入する", en: "Fill in my fields" },
        sign: { ja: "内容を確認する", en: "Review contract" },
        review: null,
        done: null,
    }
    const nextLabel = $derived(nextLabels[key]?.[i18n.locale] ?? n.next)

    function go(target: number, targetState?: string) {
        const url = new URL(page.url.href)
        url.searchParams.set("step", String(target))
        // 状態の選択肢はステップごとに違うので、移るときは消す
        if (targetState) url.searchParams.set("state", targetState)
        else url.searchParams.delete("state")
        canNext = false
        blocker = null
        goto(url, { replace: false, reset: false })
        window.scrollTo({ top: 0 })
    }

    /* 次のステップは、前のステップを終えた状態から見せる */
    const arrivalState: Partial<Record<StepKey, string>> = {
        party: "filled",
        fields: "placed",
        sign: "empty",
        review: "normal",
    }
    function next() {
        const target = stepKeys[step] as StepKey | undefined
        go(step + 1, target ? arrivalState[target] : undefined)
    }
</script>

<svelte:head>
    <title>{n.steps[key]} · {i18n.t.nav.newContract} · PrintHash</title>
</svelte:head>

<RequireKey>
    <div class="mx-auto max-w-5xl px-4 pt-6 pb-28 sm:px-8 sm:pt-8">
        <StepNav current={step} onjump={(target) => go(target)} />

        {#key `${step}:${view}`}
            {#if key === "done"}
                <div class="mt-10">
                    <StepDone />
                </div>
            {:else}
                <h1 class="mt-8 mb-6 {pageTitleClass}">{n[key].title}</h1>
                {#if key === "upload"}
                    <StepUpload {view} bind:canNext bind:blocker />
                {:else if key === "party"}
                    <StepParty {view} bind:canNext bind:blocker />
                {:else if key === "fields"}
                    <StepFields {view} bind:canNext bind:blocker />
                {:else if key === "sign"}
                    <StepSign {view} bind:canNext bind:blocker />
                {:else if key === "review"}
                    <StepReview {view} onsent={() => go(6)} ondiscard={() => go(1)} />
                {/if}
            {/if}
        {/key}
    </div>

    {#if key !== "done"}
        <!-- 戻ると次へは画面の下に固定し、紙を見ながらいつでも押せるようにする -->
        <div class="sticky bottom-0 z-20 border-t border-rule bg-paper/95 backdrop-blur-sm">
            <div class="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3 sm:px-8">
                {#if step > 1}
                    <Button variant="ghost" onclick={() => go(step - 1)}><ArrowLeft class="size-4" />{n.back}</Button>
                {/if}
                {#if key !== "review"}
                    {#if blocker}
                        <p class="ml-auto hidden min-w-0 items-center gap-1.5 text-right text-[12.5px] text-ink-3 sm:flex">
                            <CircleAlert class="size-3.5 shrink-0" /><span class="truncate">{blocker}</span>
                        </p>
                    {/if}
                    <Button class={blocker ? "ml-auto sm:ml-0" : "ml-auto"} disabled={!canNext} onclick={next} title={blocker ?? undefined}>
                        {nextLabel}<ArrowRight class="size-4" />
                    </Button>
                {/if}
            </div>
        </div>
    {/if}

    <StatePicker {states} title={n.steps[key]} />
</RequireKey>
