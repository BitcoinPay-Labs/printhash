<script lang="ts">
    /*
     * あなたの応答。相手なら自分の欄を記入して同意か辞退を、発行者なら取り下げを選ぶ。
     * 送信は確認ダイアログを通すので、ここのボタンはダイアログを開くだけにする
     */
    import CalendarCheck from "@lucide/svelte/icons/calendar-check"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import Clock from "@lucide/svelte/icons/clock"
    import CloudOff from "@lucide/svelte/icons/cloud-off"
    import FileX from "@lucide/svelte/icons/file-x"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Lock from "@lucide/svelte/icons/lock"
    import PenLine from "@lucide/svelte/icons/pen-line"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import Timer from "@lucide/svelte/icons/timer"
    import Undo2 from "@lucide/svelte/icons/undo-2"
    import { untrack } from "svelte"
    import { type Field, FieldType, type Fill, Party, ResponseType, type Stroke } from "@printhash/bsc"
    import SignaturePad from "#lib/components/new/SignaturePad.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Field_ from "#lib/components/ui/Field.svelte"
    import { cardClass, inputClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import {
        checkStrokesFill,
        checkTextFill,
        exceedsFillsPointBudget,
        isTextField,
        localDateValue,
        missingRequiredFields,
        type TextFitFn,
        textFillValue,
    } from "#lib/contract/fill-input.js"
    import { type ContractActions, RESPOND_CUTOFF_SECONDS } from "#lib/contract/status.js"
    import type { ContractNotice, DialogKind } from "#lib/contract/ui-types.js"
    import { formatDateTimeSec } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"


    let {
        fields,
        role,
        expiresAt,
        actions,
        nowSec,
        fills = $bindable(),
        fits,
        fitError = false,
        notice,
        writesEnabled,
        canResend = false,
        busy = false,
        onopen,
        onresend,
    }: {
        fields: ReadonlyArray<Field>
        role: Party | null
        expiresAt: number
        actions: ContractActions
        nowSec: number
        fills: ReadonlyMap<number, Fill>
        fits: TextFitFn | null
        fitError?: boolean
        notice: ContractNotice | null
        writesEnabled: boolean
        canResend?: boolean
        busy?: boolean
        onopen: (kind: DialogKind) => void
        onresend: () => void
    } = $props()

    const t = $derived(i18n.t)
    const a = $derived(i18n.t.contractPage.actions)
    const id = $props.id()

    /* 文字の欄の入力中の値。記入値には確かめを通ったものだけを入れる */
    let drafts = $state<Record<number, string>>({})
    let strokeDrafts = $state<Record<number, ReadonlyArray<Stroke>>>({})

    const mine = $derived(
        fields.map((field, index) => ({ field, index })).filter((x) => x.field.assignee === Party.Counterparty),
    )
    const missing = $derived(missingRequiredFields(fields, new Set(fills.keys()), Party.Counterparty))
    const requiredCount = $derived(mine.filter((x) => x.field.required).length)
    const tooManyPoints = $derived(exceedsFillsPointBudget(fills.values()))
    const minutesLeft = $derived(Math.max(0, Math.ceil((expiresAt - RESPOND_CUTOFF_SECONDS - nowSec) / 60)))
    const showPanel = $derived(
        notice !== null || canResend || actions.accept || actions.decline || actions.cancel || actions.respondClosedByExpiry,
    )
    const typeKey = { [ResponseType.Accept]: "accept", [ResponseType.Decline]: "decline", [ResponseType.Cancel]: "cancel" } as const

    function setFill(index: number, fill: Fill | null) {
        const next = new Map(fills)
        if (fill === null) next.delete(index)
        else next.set(index, fill)
        fills = next
    }

    function textProblem(field: Field, raw: string) {
        return checkTextFill(field, raw, fits)
    }

    function onText(field: Field, index: number, raw: string) {
        drafts[index] = raw
        setFill(index, textProblem(field, raw) === null ? { fieldIndex: index, kind: "text", value: textFillValue(raw) } : null)
    }

    function onStrokes(field: Field, index: number, strokes: ReadonlyArray<Stroke>) {
        strokeDrafts[index] = strokes
        setFill(
            index,
            checkStrokesFill(field, strokes) === null
                ? { fieldIndex: index, kind: "strokes", strokes: strokes.map((s) => s.slice()) }
                : null,
        )
    }

    /* フォントを読み終えたら、入力済みの文字を確かめ直す */
    $effect(() => {
        void fits
        untrack(() => {
            for (const { field, index } of mine) {
                const raw = drafts[index]
                if (raw !== undefined && isTextField(field.type)) onText(field, index, raw)
            }
        })
    })

    function fieldLabel(field: Field) {
        const kind = t.fieldType[field.type === FieldType.Signature ? "signature" : field.type === FieldType.Stamp ? "stamp" : field.type === FieldType.Date ? "date" : "text"]
        return `${field.label || kind}${field.required ? ` (${t.fields.required})` : ""}`
    }
</script>

{#if showPanel}
    <section class="{cardClass} p-5" aria-labelledby="{id}-title">
        <h2 id="{id}-title" class={sectionTitleClass}>{a.title}</h2>

        {#if notice?.kind === "sent"}
            <p class="mt-3 flex gap-2 rounded-md bg-ok-soft px-3 py-2.5 text-[13px] text-ok" role="status">
                <CircleCheck class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.sent(
                    t.contractPage.responseType[typeKey[notice.type]],
                )}
            </p>
        {:else if notice?.kind === "text"}
            <div class="mt-3 space-y-2 rounded-md {notice.tone === 'danger' ? 'bg-danger-soft' : 'bg-warn-soft'} px-3 py-2.5 text-[13px]" role="alert">
                <p class="flex gap-2 font-medium whitespace-pre-line text-ink">
                    <CircleAlert class="mt-0.5 size-4 shrink-0 {notice.tone === 'danger' ? 'text-danger' : 'text-warn'}" />{notice.text}
                </p>
                {#if notice.mayStillApply}
                    <p class="flex gap-2 text-warn"><Timer class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.mayStillApply}</p>
                {/if}
            </div>
        {/if}
        {#if canResend}
            <Button variant="commit" size="sm" class="mt-3" disabled={busy || !writesEnabled} onclick={onresend}>
                <RotateCw class="size-3.5" />{a.resendSame}
            </Button>
        {/if}

        {#if (actions.accept || actions.decline || actions.cancel) && !writesEnabled}
            <p class="mt-3 flex gap-2 text-[13px] text-ink"><CloudOff class="mt-0.5 size-4 shrink-0 text-warn" />{i18n.t.relay.writesDisabled}</p>
        {/if}

        {#if role === Party.Counterparty && (actions.accept || actions.respondClosedByExpiry)}
            <div class="mt-4 space-y-1.5 text-[13px]">
                {#if actions.respondClosedByExpiry}
                    <p class="flex gap-2 text-ink-2"><Lock class="mt-0.5 size-4 shrink-0 text-ink-3" />{a.closedByExpiry}</p>
                {:else if actions.expiryWarning}
                    <p class="flex gap-2 rounded-md bg-warn-soft px-3 py-2 font-medium text-warn" role="status">
                        <Timer class="mt-0.5 size-4 shrink-0" />{a.expiryWarning(minutesLeft)}
                    </p>
                {:else if expiresAt > 0}
                    <p class="flex gap-2 text-ink-2">
                        <Clock class="mt-0.5 size-4 shrink-0 text-ink-3" />{a.respondUntil(
                            formatDateTimeSec(expiresAt - RESPOND_CUTOFF_SECONDS, i18n.tag),
                        )}
                    </p>
                {/if}
            </div>
        {/if}

        {#if actions.accept}
            {#if mine.length > 0}
                <div class="mt-5 space-y-4 border-t border-rule pt-4">
                    <h3 class="inline-flex items-center gap-2 text-[14px] font-semibold">
                        <PenLine class="size-4 text-accent" />{a.fillTitle}
                    </h3>
                    {#if fitError}
                        <p class="text-[12.5px] text-ink" role="alert">{t.fill.fitError}</p>
                    {/if}
                    {#each mine as { field, index } (index)}
                        {#if isTextField(field.type)}
                            {@const raw = drafts[index] ?? ""}
                            {@const problem = raw.trim() === "" ? null : textProblem(field, raw)}
                            <Field_
                                label={fieldLabel(field)}
                                for="{id}-{index}"
                                error={problem && problem !== "FIT_UNAVAILABLE" ? t.fill.textProblems[problem] : null}
                            >
                                <div class="flex gap-2">
                                    <input
                                        id="{id}-{index}"
                                        class="{inputClass} {field.type === FieldType.Date ? 'hash' : ''}"
                                        placeholder={field.type === FieldType.Date ? t.fill.datePlaceholder : t.fill.textPlaceholder}
                                        inputmode={field.type === FieldType.Date ? "numeric" : undefined}
                                        maxlength={400}
                                        value={raw}
                                        disabled={busy}
                                        aria-invalid={problem && problem !== "FIT_UNAVAILABLE" ? true : undefined}
                                        oninput={(event) => onText(field, index, event.currentTarget.value)}
                                    />
                                    {#if field.type === FieldType.Date}
                                        <button
                                            type="button"
                                            class="{textActionClass} h-10 shrink-0"
                                            disabled={busy}
                                            onclick={() => onText(field, index, localDateValue())}
                                        >
                                            <CalendarCheck class="size-3.5" />{t.fill.today}
                                        </button>
                                    {/if}
                                </div>
                                {#if raw.trim() !== "" && problem === "FIT_UNAVAILABLE" && !fitError}
                                    <p class="flex items-center gap-1.5 text-[12px] text-ink-3">
                                        <LoaderCircle class="size-3 animate-spin" />{t.fill.fitLoading}
                                    </p>
                                {/if}
                            </Field_>
                        {:else}
                            <SignaturePad
                                fieldW_q={field.w_q}
                                fieldH_q={field.h_q}
                                ink={field.type === FieldType.Stamp ? "stamp" : "signature"}
                                label={fieldLabel(field)}
                                disabled={busy}
                                bind:strokes={
                                    () => strokeDrafts[index] ?? [], (next) => onStrokes(field, index, next)
                                }
                            />
                        {/if}
                    {/each}
                    <p
                        class="text-[12.5px] {missing.length === 0 ? 'text-ok' : 'text-ink-3'}"
                        aria-live="polite"
                    >
                        {t.fill.progress(requiredCount - missing.length, requiredCount)}
                    </p>
                    {#if tooManyPoints}<p class="text-[12.5px] text-ink" role="alert">{t.fill.tooManyPoints}</p>{/if}
                </div>
            {/if}
        {/if}

        {#if actions.accept || actions.decline || actions.respondClosedByExpiry}
            <div class="mt-5 grid gap-2">
                <Button
                    variant="commit"
                    size="lg"
                    class="w-full"
                    disabled={!actions.accept || busy || !writesEnabled || missing.length > 0 || tooManyPoints}
                    onclick={() => onopen("accept")}
                >
                    <PenLine class="size-4" />{a.accept}
                </Button>
                <Button
                    variant="secondary"
                    class="w-full"
                    disabled={!actions.decline || busy || !writesEnabled}
                    onclick={() => onopen("decline")}
                >
                    <FileX class="size-4" />{a.declineContract}
                </Button>
            </div>
        {:else if actions.cancel}
            <div class="mt-4">
                <Button variant="secondary" class="w-full" disabled={busy || !writesEnabled} onclick={() => onopen("cancel")}>
                    <Undo2 class="size-4" />{a.withdrawContract}
                </Button>
            </div>
        {/if}
    </section>
{/if}
