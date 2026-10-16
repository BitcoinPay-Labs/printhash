<script lang="ts">
    /*
     * ステップ 5。署名して送る内容を、全ページの紙と概要で最後に確かめる。
     * 送信は取り消せないので、このページで唯一の印の操作にする。送信の結果が分からないときは編集をやめさせ、同じ取引の再送だけを許す。
     */
    import Ban from "@lucide/svelte/icons/ban"
    import Check from "@lucide/svelte/icons/check"
    import Clock from "@lucide/svelte/icons/clock"
    import FlaskConical from "@lucide/svelte/icons/flask-conical"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Lock from "@lucide/svelte/icons/lock"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import Stamp from "@lucide/svelte/icons/stamp"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { untrack } from "svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { counterpartyKey, sampleDocument } from "#lib/mock/data.js"
    import { draftFields, localIsoDate } from "./mock.js"

    let {
        view,
        onsent,
        ondiscard,
    }: { view: string; onsent: () => void; ondiscard: () => void } = $props()

    type Stage = "reserve" | "sign" | "submit"

    const initial = untrack(() => view)
    const r = $derived(i18n.t.newContract.review)
    const stages: Stage[] = ["reserve", "sign", "submit"]

    let sending = $state<Stage | null>(initial === "sending" ? "sign" : null)
    let locked = $state(initial === "locked")
    let discardOpen = $state(false)
    const over = initial === "over"
    const LIMIT_KB = 100
    const sizeKb = over ? 128.6 : 41.2

    const failure = $derived.by(() => {
        const c = i18n.t.chainErrors
        const h = r.actionHints
        switch (initial) {
            case "network":
                return { message: c.NETWORK, hint: h.REBUILD }
            case "conflict":
                return { message: c.CONFLICT, hint: h.CONFLICT }
            case "rateLimited":
                return { message: c.RATE_LIMITED, hint: h.RETRY_LATER }
            case "expired":
                return { message: i18n.t.createErrors.RESERVATION_EXPIRED, hint: h.REBUILD }
            default:
                return null
        }
    })

    /* 自分の欄は記入済みとして描く。署名される最終の見た目に合わせる */
    const signedFields = draftFields.map((field) =>
        field.assignee === "issuer"
            ? {
                  ...field,
                  filled: true,
                  value: field.kind === "date" ? localIsoDate(0) : field.kind === "text" ? sampleDocument.issuerName : undefined,
              }
            : field,
    )
    const pages = Array.from({ length: sampleDocument.pages }, (_, index) => index + 1)
    const issuerFields = draftFields.filter((field) => field.assignee === "issuer").length

    // 本物では予約、署名と暗号化、送信を順に行う。モックでは段階だけを時間差で見せる
    function send() {
        sending = "reserve"
        setTimeout(() => (sending = "sign"), 700)
        setTimeout(() => (sending = "submit"), 1500)
        setTimeout(() => {
            sending = null
            onsent()
        }, 2300)
    }

    const stageIndex = $derived(sending ? stages.indexOf(sending) : -1)
</script>

<div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
    <!-- 文書の全ページ -->
    <section class="min-w-0 space-y-3" aria-labelledby="review-doc">
        <h2 id="review-doc" class={sectionTitleClass}>{r.docTitle}</h2>
        <div class="space-y-6 rounded-lg bg-sunken p-3 sm:p-8">
            {#each pages as page (page)}
                <div class="mx-auto max-w-[560px]">
                    <PaperSheet {page} title={sampleDocument.title} fields={signedFields} />
                </div>
            {/each}
        </div>
    </section>

    <aside class="space-y-5">
        {#if locked}
            <Notice tone="danger" icon={Lock} title={r.lockedTitle}>{r.lockedBody}</Notice>
        {/if}
        {#if initial === "clockSkew"}
            <Notice tone="warn" icon={Clock}>{r.clockSkew(-7)}</Notice>
        {/if}

        <!-- 概要 -->
        <section class="{cardClass} px-4 py-2" aria-labelledby="review-summary">
            <h2 id="review-summary" class="pt-2 pb-1 {sectionTitleClass}">{r.summaryTitle}</h2>
            <dl>
                <KeyValue label={i18n.t.newContract.upload.titleLabel}>{sampleDocument.title}</KeyValue>
                <KeyValue label={i18n.t.newContract.party.fpTitle}>
                    <HashStrip value={counterpartyKey.fpLong.replaceAll(" ", "")} />
                </KeyValue>
                <KeyValue label={i18n.t.newContract.party.namesTitle}>
                    {sampleDocument.issuerName}
                    <span class="text-ink-3"> / </span>
                    {sampleDocument.counterpartyName}
                </KeyValue>
                <KeyValue label={i18n.t.newContract.party.expiryLabel}>
                    {i18n.t.newContract.party.expiryUntil(sampleDocument.expiry)}
                </KeyValue>
                <KeyValue label={i18n.t.newContract.fields.listTitle}>
                    {i18n.t.newContract.fields.counts(issuerFields, draftFields.length - issuerFields)}
                </KeyValue>
                <KeyValue label={i18n.t.newContract.party.localeLabel}>{i18n.t.newContract.party.localeJa}</KeyValue>
            </dl>
        </section>

        <!-- オンチェーンのサイズ -->
        <section class="space-y-2" aria-labelledby="review-size">
            <div class="flex items-baseline justify-between gap-3">
                <h2 id="review-size" class={sectionTitleClass}>{r.sizeTitle}</h2>
                <p class="font-mono text-[12px] {over ? 'text-danger' : 'text-ink-2'}">{r.size(sizeKb, LIMIT_KB)}</p>
            </div>
            <div
                class="h-2 overflow-hidden rounded-full bg-sunken"
                role="meter"
                aria-valuemin={0}
                aria-valuemax={LIMIT_KB}
                aria-valuenow={sizeKb}
                aria-label={r.sizeTitle}
            >
                <div class="h-full rounded-full {over ? 'bg-danger' : 'bg-ink'}" style:width="{Math.min(100, (sizeKb / LIMIT_KB) * 100)}%"></div>
            </div>
            {#if over}<p class="text-[12.5px] text-danger" role="alert">{r.sizeOver}</p>{/if}
        </section>

        <!-- 送信 -->
        <section class="space-y-3 border-t border-rule pt-5">
            <ul class="space-y-1.5 text-[12.5px] text-ink-2">
                <li class="flex items-start gap-2"><Ban class="mt-0.5 size-3.5 shrink-0" />{r.irreversible}</li>
                <li class="flex items-start gap-2"><FlaskConical class="mt-0.5 size-3.5 shrink-0" />{r.testnet}</li>
            </ul>

            {#if failure && !sending}
                <Notice tone="danger" icon={TriangleAlert} title={failure.message}>{failure.hint}</Notice>
            {/if}

            {#if sending}
                <ol class="space-y-2 rounded-md border border-rule p-3" aria-live="polite">
                    {#each stages as stage, index (stage)}
                        <li class="flex items-center gap-2.5 text-[13px] {index <= stageIndex ? 'text-ink' : 'text-ink-3'}">
                            {#if index < stageIndex}
                                <Check class="size-4 text-ok" />
                            {:else if index === stageIndex}
                                <LoaderCircle class="size-4 animate-spin" />
                            {:else}
                                <span class="grid size-4 place-items-center"><span class="size-1.5 rounded-full bg-rule-strong"></span></span>
                            {/if}
                            {r.sending[stage]}
                        </li>
                    {/each}
                </ol>
            {:else if locked}
                <Button variant="seal" size="lg" class="w-full" onclick={send}>
                    <RotateCw class="size-4" />{r.resend}
                </Button>
            {:else}
                <Button variant="seal" size="lg" class="w-full" onclick={send} disabled={over}>
                    <Stamp class="size-4" />{r.send}
                </Button>
            {/if}

            {#if !sending}
                <Button variant="ghost" size="sm" class="w-full" onclick={() => (discardOpen = true)}>
                    <Trash2 class="size-3.5" />{r.discard}
                </Button>
            {/if}
        </section>
    </aside>
</div>

<Dialog open={discardOpen} onclose={() => (discardOpen = false)} title={r.discardTitle} width="sm">
    <p class="flex items-start gap-2 text-[13px] leading-relaxed text-ink-2">
        <TriangleAlert class="mt-0.5 size-4 shrink-0 text-danger" />{r.discardBody}
    </p>
    <div class="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onclick={() => (discardOpen = false)}>{i18n.t.common.cancel}</Button>
        <Button
            variant="danger"
            onclick={() => {
                discardOpen = false
                ondiscard()
            }}>{r.discardConfirm}</Button
        >
    </div>
</Dialog>
