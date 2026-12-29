<script lang="ts">
    /*
     * 新規契約のウィザード（SPEC §8.2）。/new?step=upload|party|fields|sign|review|done。
     * 下書きはメモリだけ。空の下書きでは upload 以外を戻し、後のステップは前のステップを終えてから。
     * 下書きがある間はページを離れる前に確かめる。?to=<pub66>（招待のリンク）は相手の欄に入れる
     */
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import { goto } from "$app/navigation"
    import { page } from "$app/state"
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
    import { inviteTarget } from "#lib/invite.js"
    import {
        fieldsProblems,
        firstIncompleteStep,
        hasDraft,
        parseStep,
        partyProblems,
        resolveStep,
        STEPS,
        type Step,
        signProblems,
        stepIndex,
        uploadProblems,
    } from "#lib/new/draft.js"
    import { clearDone, ensureOwner, newContractStore, setPrefillTo, updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { isLocked } from "#lib/new/submit-contract.js"
    import { NowSec } from "#lib/now.svelte.js"
    import { session } from "#lib/session.svelte.js"

    const n = $derived(i18n.t.newContract)
    const now = new NowSec(30_000)
    const key = $derived(session.key)
    const st = $derived(newContract.state)

    $effect(() => {
        if (!key) return
        ensureOwner(key.pubHex)
        const to = inviteTarget(window.location.search)
        if (to !== null) {
            setPrefillTo(to)
            const matched = session.contacts.find((c) => c.pubHex === to.toLowerCase())
            const current = newContractStore.getState().draft
            if (current.counterpartyInput === "" || (matched?.name && current.counterpartyName === "")) {
                updateDraft((d) => ({
                    ...d,
                    counterpartyInput: d.counterpartyInput === "" ? to : d.counterpartyInput,
                    counterpartyName: d.counterpartyName === "" && matched?.name ? matched.name : d.counterpartyName,
                }))
            }
        }
    })

    const requested = $derived(parseStep(page.url.searchParams.get("step")))
    const locked = $derived(isLocked(st.send))
    const sending = $derived(st.sending !== null)
    const ctx = $derived({
        selfPub33: key?.pub33 ?? new Uint8Array(33),
        nowSec: now.current,
        fits: null,
        hasDone: st.done !== null,
        locked,
        sending,
    })
    const owned = $derived(key !== null && st.ownerPubHex === key.pubHex)
    const effective = $derived<Step>(owned ? resolveStep(requested, st.draft, ctx) : "upload")
    const maxReachable = $derived<Step>(
        st.draft.pdf === null ? "upload" : locked || sending ? "review" : firstIncompleteStep(st.draft, ctx),
    )

    function href(step: Step): string {
        const url = new URL(page.url.href)
        url.searchParams.delete("to")
        if (step === "upload") url.searchParams.delete("step")
        else url.searchParams.set("step", step)
        return `${url.pathname}${url.search}`
    }

    $effect(() => {
        if (owned && effective !== requested) void goto(href(effective), { replace: true, reset: false })
    })

    /* 下書きがある間は、閉じる前と再読み込みの前に確かめる */
    const draftPresent = $derived(hasDraft(st.draft) || locked || sending)
    $effect(() => {
        if (!draftPresent) return
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            e.preventDefault()
            e.returnValue = ""
        }
        window.addEventListener("beforeunload", onBeforeUnload)
        return () => window.removeEventListener("beforeunload", onBeforeUnload)
    })

    function go(step: Step) {
        void goto(href(step))
    }

    /* 次へ進めない理由。最初の 1 つだけを出す */
    const blocker = $derived.by((): string | null => {
        const d = st.draft
        const t = i18n.t
        switch (effective) {
            case "upload": {
                const p = uploadProblems(d)
                if (p.includes("NO_PDF")) return null
                if (p.includes("QUALITY_ERROR")) return n.upload.blockedByErrors
                if (p.includes("ACK_REQUIRED")) return n.upload.ackRequired
                const title = p.find((x) => x.startsWith("TITLE_"))
                return title ? n.textProblems[title.slice(6) as keyof typeof n.textProblems] : null
            }
            case "party": {
                const p = partyProblems(d, ctx.selfPub33, now.current)[0]
                if (!p) return null
                if (p.kind === "counterparty") return t.pubErrors[p.code]
                if (p.kind === "expiry") return n.party.expiryProblems[p.code]
                return n.textProblems[p.code]
            }
            case "fields": {
                const p = fieldsProblems(d)[0]
                return p ? n.fields.problems[p] : null
            }
            case "sign": {
                const p = signProblems(d, null)[0]
                return p ? n.sign.problems[p] : null
            }
            default:
                return null
        }
    })
    const canNext = $derived(
        effective !== "review" && effective !== "done" && stepIndex(maxReachable) > stepIndex(effective),
    )
    const nextLabel = $derived(effective in n.nextLabels ? n.nextLabels[effective as keyof typeof n.nextLabels] : n.next)
    const nextStep = $derived(STEPS[stepIndex(effective) + 1] as Step)
</script>

<svelte:head>
    <title>{n.steps[effective]} · {i18n.t.nav.newContract} · PrintHash</title>
</svelte:head>

<div class="container-page pt-6 pb-28 sm:pt-8">
    {#if effective !== "done"}
        <StepNav
            current={stepIndex(effective) + 1}
            maxReachable={stepIndex(maxReachable) + 1}
            disabled={sending}
            onjump={(i) => go(STEPS[i - 1] as Step)}
        />
    {/if}

    {#if effective === "done" && st.done}
        <div class="mt-10">
            <StepDone
                done={st.done}
                onanother={() => {
                    clearDone()
                    go("upload")
                }}
            />
        </div>
    {:else if owned}
        <h1 class="mt-8 mb-6 {pageTitleClass}">{n[effective === "done" ? "upload" : effective].title}</h1>
        {#if effective === "upload"}
            <StepUpload />
        {:else if effective === "party"}
            <StepParty nowSec={now.current} />
        {:else if effective === "fields"}
            <StepFields />
        {:else if effective === "sign"}
            <StepSign />
        {:else if effective === "review"}
            <StepReview nowSec={now.current} ondiscard={() => go("upload")} />
        {/if}
    {/if}
</div>

{#if effective !== "done"}
    <!-- 戻ると次へは画面の下に固定し、紙を見ながらいつでも押せるようにする -->
    <div class="sticky bottom-0 z-20 border-t border-rule bg-paper/95 backdrop-blur-sm">
        <div class="container-page flex items-center gap-3 py-3">
            {#if effective !== "upload" && !sending}
                <Button variant="ghost" onclick={() => go(STEPS[stepIndex(effective) - 1] as Step)}
                    ><ArrowLeft class="size-4" />{n.back}</Button
                >
            {/if}
            {#if effective !== "review"}
                {#if blocker}
                    <p class="ml-auto hidden min-w-0 items-center gap-1.5 text-right text-[12.5px] text-ink-3 sm:flex">
                        <CircleAlert class="size-3.5 shrink-0" /><span class="truncate">{blocker}</span>
                    </p>
                {/if}
                <Button
                    class={blocker ? "ml-auto sm:ml-0" : "ml-auto"}
                    disabled={!canNext}
                    onclick={() => go(nextStep)}
                    title={blocker ?? undefined}
                >
                    {nextLabel}<ArrowRight class="size-4" />
                </Button>
            {/if}
        </div>
    </div>
{/if}
