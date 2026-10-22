<script lang="ts">
    /*
     * ステップ 5。署名して送る内容を、描いた PDF と概要で最後に確かめる（SPEC §8.2、§7.1）。
     * 送信は取り消せないので、このページで唯一の印の操作にする。送信の結果が分からないときは編集をやめさせ、同じ取引の再送だけを許す
     */
    import Ban from "@lucide/svelte/icons/ban"
    import Check from "@lucide/svelte/icons/check"
    import Clock from "@lucide/svelte/icons/clock"
    import CloudOff from "@lucide/svelte/icons/cloud-off"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Lock from "@lucide/svelte/icons/lock"
    import PenLine from "@lucide/svelte/icons/pen-line"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import {
        buildContractPlain,
        type CodecError,
        type ContractPlain,
        type DocDraft,
        Locale as DocLocale,
        estimatePayloadC,
        fpLong,
        MAX_PAYLOAD_BYTES,
        type PayloadEstimate,
        parseCounterpartyPub,
    } from "@printhash/bsc"
    import DocumentPanel from "#lib/components/contract/DocumentPanel.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { relayClient } from "#lib/chain-clients.js"
    import { previewRenderInput } from "#lib/contract/render-input.js"
    import { chainErrorText } from "#lib/contract/status.js"
    import { formatDateTimeSec } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { Messages } from "#lib/i18n/types.js"
    import {
        buildDocDraft,
        checkExpiry,
        docDraftOf,
        expiresAtOf,
        fieldCounts,
        PLACEHOLDER_ANCHOR,
        withAnchor,
    } from "#lib/new/draft.js"
    import { discardDraft, setCreatedAt } from "#lib/new/draft-store.js"
    import { runContractSend } from "#lib/new/send-run.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { CLOCK_SKEW_HINT_SECONDS, isLocked, type SendError } from "#lib/new/submit-contract.js"
    import { relay } from "#lib/relay.svelte.js"
    import { reportRelayError } from "#lib/relay-status.js"
    import { RenderedContract } from "#lib/rendered.svelte.js"
    import { session } from "#lib/session.svelte.js"

    let { nowSec, ondiscard }: { nowSec: number; ondiscard: () => void } = $props()

    type Prepared =
        | { kind: "pending" }
        | { kind: "error"; message: (t: Messages) => string }
        | { kind: "ready"; docDraft: DocDraft; contract: ContractPlain; estimate: PayloadEstimate }

    const r = $derived(i18n.t.newContract.review)
    const stages = ["reserve", "sign", "submit"] as const
    const st = $derived(newContract.state)
    const draft = $derived(st.draft)
    const locked = $derived(isLocked(st.send))
    /* 結果が分からない送信があれば、その Doc を見せる（再送で送るのはそれだけ） */
    const lockedDoc = $derived(locked ? (st.send.created?.doc ?? null) : null)
    let discardOpen = $state(false)

    $effect(() => {
        if (st.createdAt === null && !locked) setCreatedAt(Math.floor(Date.now() / 1000))
    })

    function codecText(t: Messages, e: CodecError): string {
        return `${t.codecRules[e.rule]} (${e.path})`
    }

    /* 署名と見積もりは重いので、入力が同じなら前の結果を使う。送信の段が変わるたびに PDF を描き直さないため */
    let cache: { deps: readonly unknown[]; value: Prepared } | null = null

    const prepared = $derived.by((): Prepared => {
        const deps = [session.key, lockedDoc, lockedDoc === null ? draft : null, st.createdAt, newContract.docLocale]
        if (cache && cache.deps.length === deps.length && cache.deps.every((d, i) => d === deps[i])) return cache.value
        const value = prepare()
        cache = { deps, value }
        return value
    })

    function prepare(): Prepared {
        const key = session.key
        if (!key) return { kind: "pending" }
        let docDraft: DocDraft
        if (lockedDoc !== null) {
            docDraft = docDraftOf(lockedDoc)
        } else {
            const createdAt = st.createdAt
            if (createdAt === null) return { kind: "pending" }
            const counterparty = parseCounterpartyPub(draft.counterpartyInput, key.pub33)
            if (!counterparty.ok) {
                const code = counterparty.error.code
                return { kind: "error", message: (t) => t.pubErrors[code] }
            }
            const built = buildDocDraft(draft, {
                issuerPub33: key.pub33,
                counterpartyPub33: counterparty.value.pub33,
                locale: newContract.docLocale,
                createdAt,
            })
            if (!built.ok) return { kind: "error", message: (t) => t.newContract.review.buildFailed }
            docDraft = built.value
        }
        const cp = buildContractPlain(withAnchor(docDraft, PLACEHOLDER_ANCHOR), key.priv)
        if (!cp.ok) {
            const e = cp.error
            return { kind: "error", message: (t) => `${t.newContract.review.invalidDoc} ${codecText(t, e)}` }
        }
        const est = estimatePayloadC(docDraft, key.priv)
        if (!est.ok) {
            const e = est.error
            return { kind: "error", message: (t) => `${t.newContract.review.invalidDoc} ${codecText(t, e)}` }
        }
        return { kind: "ready", docDraft, contract: cp.value.contract, estimate: est.value }
    }

    const input = $derived(prepared.kind === "ready" ? previewRenderInput(prepared.contract) : null)
    const rendered = new RenderedContract(() => input)
    const maxPayload = $derived(Math.min(MAX_PAYLOAD_BYTES, relay.state.health?.maxPayloadBytes ?? MAX_PAYLOAD_BYTES))
    const tooLarge = $derived(prepared.kind === "ready" && prepared.estimate.payloadBytes > maxPayload)
    const expiryProblem = $derived(checkExpiry(draft.expiry, nowSec))
    const sending = $derived(st.sending)
    const stageIndex = $derived(sending ? stages.indexOf(sending) : -1)
    const canSend = $derived(
        prepared.kind === "ready" &&
            !tooLarge &&
            relay.writesEnabled &&
            sending === null &&
            (locked || expiryProblem === null),
    )

    const summary = $derived.by(() => {
        if (lockedDoc !== null) {
            const m = lockedDoc.meta
            return {
                title: m.title,
                issuerName: m.issuerName,
                counterpartyName: m.counterpartyName,
                locale: m.locale,
                fpLong: fpLong(m.counterpartyPub),
                expiresAt: m.expiresAt,
                counts: fieldCounts(lockedDoc.fields),
            }
        }
        const counterparty = session.key ? parseCounterpartyPub(draft.counterpartyInput, session.key.pub33) : null
        return {
            title: draft.title.trim(),
            issuerName: draft.issuerName.trim(),
            counterpartyName: draft.counterpartyName.trim(),
            locale: newContract.docLocale,
            fpLong: counterparty?.ok ? fpLong(counterparty.value.pub33) : "",
            expiresAt: expiresAtOf(draft.expiry),
            counts: fieldCounts(draft.fields),
        }
    })

    function sendErrorText(t: Messages, e: SendError): string {
        switch (e.kind) {
            case "reserve":
                return `${t.newContract.review.reserveFailed} ${chainErrorText(t, e.error)}`
            case "create":
                return `${t.createErrors[e.error.code]}${e.error.codec ? ` ${codecText(t, e.error.codec)}` : ""}`
            case "submit":
                return `${chainErrorText(t, e.error)} ${t.newContract.review.actionHints[e.action]}`
            case "mismatch":
                return t.newContract.review.mismatch
        }
    }

    function send() {
        const key = session.key
        if (prepared.kind !== "ready" || !key || !canSend) return
        void runContractSend({
            relay: relayClient(),
            issuerPriv: key.priv,
            docDraft: prepared.docDraft,
            reviewedDocBytes: prepared.contract.docBytes,
            onRelayError: reportRelayError,
        })
    }

    const kb = (bytes: number) => (bytes / 1024).toFixed(1)
</script>

<div class="grid gap-8">
    {#if locked}
        <Notice tone="danger" icon={Lock} title={r.lockedTitle}>{r.lockedBody}</Notice>
    {/if}

    <section class="min-w-0 space-y-3" aria-labelledby="review-doc">
        <h2 id="review-doc" class={sectionTitleClass}>{r.docTitle}</h2>
        {#if prepared.kind === "ready"}
            <DocumentPanel doc={prepared.contract.doc} {input} {rendered} />
        {:else if prepared.kind === "error"}
            <Notice tone="danger" icon={TriangleAlert}>{prepared.message(i18n.t)}</Notice>
        {:else}
            <p class="flex min-h-[320px] items-center justify-center gap-2 text-[13px] text-ink-3" role="status">
                <LoaderCircle class="size-4 animate-spin" />{r.preparing}
            </p>
        {/if}
    </section>

    <aside class="space-y-5">
        {#if st.clockSkewSeconds !== null && Math.abs(st.clockSkewSeconds) > CLOCK_SKEW_HINT_SECONDS}
            <Notice tone="warn" icon={Clock}>{r.clockSkew(Math.round(st.clockSkewSeconds / 60))}</Notice>
        {/if}

        <section class="{cardClass} px-4 py-2" aria-labelledby="review-summary">
            <h2 id="review-summary" class="pt-2 pb-1 {sectionTitleClass}">{r.summaryTitle}</h2>
            <dl>
                <KeyValue label={i18n.t.newContract.upload.titleLabel}>{summary.title}</KeyValue>
                <KeyValue label={i18n.t.newContract.party.fpTitle}>
                    <HashStrip value={summary.fpLong.toUpperCase()} />
                </KeyValue>
                {#if summary.issuerName || summary.counterpartyName}
                    <KeyValue label={i18n.t.newContract.party.namesTitle}>
                        {summary.issuerName || i18n.t.common.none}
                        <span class="text-ink-3"> / </span>
                        {summary.counterpartyName || i18n.t.common.none}
                    </KeyValue>
                {/if}
                <KeyValue label={i18n.t.newContract.party.expiryLabel}>
                    {summary.expiresAt > 0 ? formatDateTimeSec(summary.expiresAt, i18n.tag) : i18n.t.newContract.party.expiryNone}
                </KeyValue>
                <KeyValue label={i18n.t.newContract.fields.listTitle}>
                    {i18n.t.newContract.fields.counts(summary.counts.issuer, summary.counts.counterparty)}
                </KeyValue>
                <KeyValue label={i18n.t.newContract.party.localeLabel}>
                    {summary.locale === DocLocale.Ja ? i18n.t.newContract.party.localeJa : i18n.t.newContract.party.localeEn}
                </KeyValue>
            </dl>
        </section>

        {#if prepared.kind === "ready"}
            <section class="space-y-2" aria-labelledby="review-size">
                <div class="flex items-baseline justify-between gap-3">
                    <h2 id="review-size" class={sectionTitleClass}>{r.sizeTitle}</h2>
                    <p class="font-mono text-[12px] {tooLarge ? 'text-danger' : 'text-ink-2'}">
                        {r.size(kb(prepared.estimate.payloadBytes), kb(maxPayload))}
                    </p>
                </div>
                <div
                    class="h-2 overflow-hidden rounded-full bg-sunken"
                    role="meter"
                    aria-valuemin={0}
                    aria-valuemax={maxPayload}
                    aria-valuenow={prepared.estimate.payloadBytes}
                    aria-label={r.sizeTitle}
                >
                    <div
                        class="h-full rounded-full {tooLarge ? 'bg-danger' : 'bg-ink'}"
                        style:width="{Math.min(100, (prepared.estimate.payloadBytes / maxPayload) * 100)}%"
                    ></div>
                </div>
                <p class="font-mono text-[11.5px] text-ink-3">
                    {r.sizeDetail(kb(prepared.estimate.contractPlainBytes), kb(prepared.estimate.compressedBytes))}
                </p>
                {#if tooLarge}<p class="text-[12.5px] text-ink" role="alert">{r.sizeOver}</p>{/if}
            </section>
        {/if}

        <section class="space-y-3 border-t border-rule pt-5">
            <ul class="space-y-1.5 text-[12.5px] text-ink-2">
                <li class="flex items-start gap-2"><Ban class="mt-0.5 size-3.5 shrink-0" />{r.irreversible}</li>
            </ul>

            {#if !locked && expiryProblem === "PAST"}
                <Notice tone="danger" icon={TriangleAlert}>{r.expiryPast}</Notice>
            {/if}
            {#if !relay.writesEnabled}
                <p class="flex gap-2 text-[13px] text-ink"><CloudOff class="mt-0.5 size-4 shrink-0 text-warn" />{i18n.t.relay.writesDisabled}</p>
            {/if}
            {#if st.sendError && !sending}
                <Notice tone="danger" icon={TriangleAlert}>{sendErrorText(i18n.t, st.sendError)}</Notice>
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
                <p class="text-[12px] text-ink-3">{r.sendingLocked}</p>
            {:else if locked}
                <Button variant="commit" size="lg" class="w-full" onclick={send} disabled={!canSend}>
                    <RotateCw class="size-4" />{r.resend}
                </Button>
            {:else}
                <Button variant="commit" size="lg" class="w-full" onclick={send} disabled={!canSend}>
                    <PenLine class="size-4" />{r.send}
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
                discardDraft()
                ondiscard()
            }}>{r.discardConfirm}</Button
        >
    </div>
</Dialog>
