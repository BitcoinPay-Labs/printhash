<script lang="ts">
    /*
     * あなたの応答。相手なら自分の欄を記入して同意か辞退を、発行者なら取り下げを選ぶ。
     * 送信は確認ダイアログを通すので、ここのボタンはダイアログを開くだけにする。
     */
    import CalendarCheck from "@lucide/svelte/icons/calendar-check"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import Clock from "@lucide/svelte/icons/clock"
    import FileX from "@lucide/svelte/icons/file-x"
    import Lock from "@lucide/svelte/icons/lock"
    import PenLine from "@lucide/svelte/icons/pen-line"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import Timer from "@lucide/svelte/icons/timer"
    import Undo2 from "@lucide/svelte/icons/undo-2"
    import Button from "#lib/components/ui/Button.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import { cardClass, inputClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type SheetField, sampleDocument } from "#lib/mock/data.js"
    import { type DialogKind, formatDateTime, type NoticeKind, type Scenario } from "./mock.js"
    import SignaturePad from "./SignaturePad.svelte"

    let {
        scenario,
        fields,
        values = $bindable(),
        strokes = $bindable(),
        notice,
        onopen,
    }: {
        scenario: Scenario
        fields: SheetField[]
        values: Record<string, string>
        strokes: Record<string, number>
        notice?: NoticeKind
        onopen: (kind: DialogKind) => void
    } = $props()

    const t = $derived(i18n.t)
    const a = $derived(i18n.t.contractPage.actions)
    const ja = $derived(i18n.locale === "ja")
    const id = $props.id()

    const mine = $derived(fields.filter((f) => f.assignee === "counterparty"))
    const isFilled = (f: SheetField) =>
        f.kind === "signature" ? (strokes[f.id] ?? 0) > 0 : (values[f.id] ?? "").trim() !== ""
    const required = $derived(mine.filter((f) => f.required))
    const requiredDone = $derived(required.filter(isFilled).length)

    const canRespond = $derived(scenario.role === "counterparty" && scenario.status === "PENDING")
    const canCancel = $derived(
        scenario.role === "issuer" && (scenario.status === "PENDING" || scenario.status === "EXPIRED"),
    )
    const closed = $derived(scenario.expiry === "closed")
    /* 締め切りは期限日の終わり。モックなので日付から固定で作る */
    const deadline = $derived(formatDateTime(`${sampleDocument.expiry}T23:59:00+09:00`, i18n.locale))
    const sentLabel = $derived(a.accept)

    function today() {
        return new Date().toISOString().slice(0, 10)
    }
</script>

<section class="{cardClass} p-5" aria-labelledby="{id}-title">
    <h2 id="{id}-title" class={sectionTitleClass}>{a.title}</h2>

    {#if notice === "sent"}
        <p class="mt-3 flex gap-2 rounded-md bg-ok-soft px-3 py-2.5 text-[13px] text-ok" role="status">
            <CircleCheck class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.sent(sentLabel).split(/(?<=。)|(?<=\.)\s/)[0]}
        </p>
    {:else if notice === "conflict"}
        <div class="mt-3 space-y-1 rounded-md bg-danger-soft px-3 py-2.5 text-[13px]" role="alert">
            <p class="flex gap-2 font-medium text-danger"><CircleAlert class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.conflict}</p>
            <p class="pl-6 text-ink-2">{t.respondErrors.ALREADY_SPENT}</p>
        </div>
    {:else if notice === "failed"}
        <div class="mt-3 space-y-2 rounded-md bg-danger-soft px-3 py-2.5 text-[13px]" role="alert">
            <p class="flex gap-2 font-medium text-danger"><CircleAlert class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.failed}</p>
            <p class="pl-6 text-ink-2">{t.chainErrors.TIMEOUT}</p>
            <p class="flex gap-2 text-warn"><Timer class="mt-0.5 size-4 shrink-0" />{t.contractPage.notices.mayStillApply}</p>
            <Button variant="commit" size="sm" class="ml-6"><RotateCw class="size-3.5" />{a.resendSame}</Button>
        </div>
    {/if}

    {#if canRespond}
        <div class="mt-4 space-y-1.5 text-[13px]">
            {#if closed}
                <p class="flex gap-2 text-ink-2"><Lock class="mt-0.5 size-4 shrink-0 text-ink-3" />{a.closedByExpiry}</p>
            {:else if scenario.expiry === "soon"}
                <p class="flex gap-2 rounded-md bg-warn-soft px-3 py-2 font-medium text-warn" role="status">
                    <Timer class="mt-0.5 size-4 shrink-0" />{a.expiryWarning(7)}
                </p>
            {:else}
                <p class="flex gap-2 text-ink-2"><Clock class="mt-0.5 size-4 shrink-0 text-ink-3" />{a.respondUntil(deadline)}</p>
            {/if}
        </div>

        {#if !closed}
            <div class="mt-5 space-y-4 border-t border-rule pt-4">
                <div class="flex items-baseline justify-between gap-2">
                    <h3 class="inline-flex items-center gap-2 text-[14px] font-semibold"><PenLine class="size-4 text-accent" />{a.fillTitle}</h3>
                </div>
                {#each mine as field (field.id)}
                    {#if field.kind === "signature"}
                        <SignaturePad
                            kind={field.kind}
                            label="{field.label}{field.required ? ` (${t.fields.required})` : ''}"
                            bind:strokes={() => strokes[field.id] ?? 0, (next) => (strokes[field.id] = next)}
                        />
                    {:else}
                        <Field
                            label="{field.label}{field.required ? ` (${t.fields.required})` : ''}"
                            for="{id}-{field.id}"
                        >
                            <div class="flex gap-2">
                                <input
                                    id="{id}-{field.id}"
                                    class="{inputClass} {field.kind === 'date' ? 'hash' : ''}"
                                    placeholder={field.kind === "date" ? t.fill.datePlaceholder : t.fill.textPlaceholder}
                                    inputmode={field.kind === "date" ? "numeric" : undefined}
                                    bind:value={values[field.id]}
                                />
                                {#if field.kind === "date"}
                                    <button type="button" class="{textActionClass} h-11 shrink-0" onclick={() => (values[field.id] = today())}>
                                        <CalendarCheck class="size-3.5" />{t.fill.today}
                                    </button>
                                {/if}
                            </div>
                        </Field>
                    {/if}
                {/each}
                <p class="text-[12.5px] {requiredDone === required.length ? 'text-ok' : 'text-ink-3'}" aria-live="polite">
                    {t.fill.progress(requiredDone, required.length)}
                </p>
            </div>
        {/if}

        <div class="mt-5 grid gap-2">
            <Button
                variant="commit"
                size="lg"
                class="w-full"
                disabled={closed || requiredDone < required.length}
                onclick={() => onopen("accept")}
            >
                <PenLine class="size-4" />{a.accept}
            </Button>
            <Button variant="secondary" class="w-full" disabled={closed} onclick={() => onopen("decline")}>
                <FileX class="size-4" />{ja ? "契約を辞退" : "Decline contract"}
            </Button>
        </div>
    {:else if canCancel}
        <div class="mt-4">
            <Button variant="secondary" class="w-full" onclick={() => onopen("cancel")}>
                <Undo2 class="size-4" />{ja ? "契約を取り下げ" : "Withdraw contract"}
            </Button>
        </div>
    {/if}
</section>
