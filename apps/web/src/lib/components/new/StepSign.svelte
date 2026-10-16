<script lang="ts">
    /*
     * ステップ 4。自分に割り当てた欄を記入する。紙の上では自分の欄だけを強調し、記入は右のパネルで行う。
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import { untrack } from "svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import SheetFieldView from "#lib/components/doc/SheetField.svelte"
    import { cardClass, inputClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type SheetField, sampleDocument } from "#lib/mock/data.js"
    import { draftFields, localIsoDate, sampleStrokes } from "./mock.js"
    import PagePager from "./PagePager.svelte"
    import SignaturePad from "./SignaturePad.svelte"

    let {
        view,
        canNext = $bindable(false),
        blocker = $bindable<string | null>(null),
    }: { view: string; canNext?: boolean; blocker?: string | null } = $props()

    type Fill = { strokes: [number, number][][]; text: string; touched: boolean }

    const initial = untrack(() => view)
    const s = $derived(i18n.t.newContract.sign)
    const fill = $derived(i18n.t.fill)
    const mine = draftFields.filter((field) => field.assignee === "issuer")

    const initialFill = (field: SheetField): Fill => {
        const signed = initial === "partial" || initial === "done" || initial === "tooMany"
        const all = initial === "done" || initial === "tooMany"
        if (field.kind === "signature" || field.kind === "stamp") return { strokes: signed ? sampleStrokes() : [], text: "", touched: false }
        if (field.kind === "date") return { strokes: [], text: all ? localIsoDate(0) : "", touched: initial === "partial" }
        return { strokes: [], text: all ? sampleDocument.issuerName : "", touched: false }
    }
    let fills = $state<Record<string, Fill>>(Object.fromEntries(mine.map((field) => [field.id, initialFill(field)])))
    let activeId = $state<string | null>(mine[0]?.id ?? null)
    let currentPage = $state(2)

    const isFilled = (field: SheetField) => {
        const value = fills[field.id]
        if (!value) return false
        return field.kind === "signature" || field.kind === "stamp" ? value.strokes.length > 0 : value.text.trim().length > 0
    }

    function textProblem(field: SheetField): string | null {
        const value = fills[field.id]
        if (!value) return null
        const text = value.text.trim()
        const problems = fill.textProblems
        if (!text) return value.touched && field.required ? problems.EMPTY : null
        if ([...text].length > 200) return problems.TOO_LONG
        if (field.kind === "date") {
            const date = new Date(`${text}T00:00:00`)
            if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(date.getTime()) || localDate(date) !== text)
                return problems.BAD_DATE
        }
        return null
    }
    const localDate = (date: Date) =>
        `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

    const required = mine.filter((field) => field.required)
    const doneCount = $derived(required.filter((field) => isFilled(field)).length)
    const allDone = $derived(doneCount === required.length)
    const hasTextProblem = $derived(mine.some((field) => textProblem(field)))
    const tooMany = initial === "tooMany"

    /* 紙に描く欄。記入済みかどうかと値を反映し、自分の欄だけを強調する */
    const sheetFields = $derived(
        draftFields.map((field) => {
            const value = fills[field.id]
            if (!value) return field
            return { ...field, filled: isFilled(field), value: value.text || undefined }
        }),
    )

    $effect(() => {
        canNext = allDone && !hasTextProblem && !tooMany
        blocker = tooMany ? s.problems.TOO_MANY_POINTS : !allDone ? s.problems.MISSING_REQUIRED : null
    })
</script>

{#snippet fieldView(field: SheetField)}
    {#if field.assignee === "issuer"}
        <div
            class="size-full rounded-[2px] {activeId === field.id ? 'ring-2 ring-sheet-ink ring-offset-1 ring-offset-sheet' : ''}"
        >
            <SheetFieldView {field} highlight={activeId === field.id && !field.filled} />
        </div>
    {:else}
        <!-- 相手の欄は触れないので薄く見せる -->
        <div class="pointer-events-none size-full opacity-35"><SheetFieldView {field} /></div>
    {/if}
{/snippet}

<div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
    <section class="min-w-0 space-y-3" aria-label={s.previewTitle}>
        <div class="rounded-lg bg-sunken p-3 sm:p-8">
            <div class="mx-auto max-w-[560px]">
                <PaperSheet
                    page={currentPage}
                    title={sampleDocument.title}
                    fields={sheetFields}
                    onselect={(field) => {
                        if (field.assignee === "issuer") activeId = field.id
                    }}
                    field={fieldView}
                />
            </div>
        </div>
        <PagePager bind:page={currentPage} total={sampleDocument.pages} />
    </section>

    <aside class="space-y-4">
        <div class="flex items-baseline justify-between gap-3">
            <h2 class="text-[14px] font-semibold">{s.panelTitle}</h2>
            <p class="font-mono text-[12px] {allDone ? 'text-ok' : 'text-ink-3'}">{fill.progress(doneCount, required.length)}</p>
        </div>

        {#each mine as field (field.id)}
            {@const value = fills[field.id]}
            {@const problem = textProblem(field)}
            {#if value}
                <!-- 記入欄へのフォーカスでも同じ切り替えが起きるので、クリックはマウスの補助にとどめる -->
                <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
                <section
                    class="{cardClass} space-y-3 p-4 transition-shadow {activeId === field.id ? 'ring-1 ring-ink' : ''}"
                    onfocusin={() => (activeId = field.id)}
                    onclick={() => (activeId = field.id)}
                >
                    <div class="flex items-center gap-2">
                        {#if isFilled(field)}<CircleCheck class="size-4 shrink-0 text-ok" />{:else}<span
                                class="size-4 shrink-0 rounded-full border border-control"
                            ></span>{/if}
                        <p class="min-w-0 flex-1 truncate text-[13.5px] font-medium">{field.label}</p>
                        <span class="text-[11.5px] text-ink-3">{i18n.t.fieldType[field.kind]}</span>
                        <span class="text-[11.5px] {field.required ? 'text-ink-2' : 'text-ink-3'}"
                            >{field.required ? i18n.t.fields.required : i18n.t.fields.optional}</span
                        >
                    </div>
                    {#if field.kind === "signature" || field.kind === "stamp"}
                        <SignaturePad
                            bind:strokes={value.strokes}
                            kind={field.kind}
                            error={tooMany ? fill.tooManyPoints : null}
                        />
                    {:else}
                        <div class="flex gap-2">
                            <input
                                class="{inputClass} {field.kind === 'date' ? 'font-mono' : ''}"
                                placeholder={field.kind === "date" ? fill.datePlaceholder : fill.textPlaceholder}
                                inputmode={field.kind === "date" ? "numeric" : "text"}
                                aria-label={field.label}
                                aria-invalid={problem ? "true" : undefined}
                                bind:value={value.text}
                                onblur={() => (value.touched = true)}
                            />
                            {#if field.kind === "date"}
                                <button
                                    type="button"
                                    class="{textActionClass} h-10 shrink-0 border border-control px-3"
                                    onclick={() => {
                                        value.text = localIsoDate(0)
                                        value.touched = true
                                    }}>{fill.today}</button
                                >
                            {/if}
                        </div>
                        {#if problem}<p class="text-[12.5px] text-danger" role="alert">{problem}</p>{/if}
                    {/if}
                </section>
            {/if}
        {/each}
    </aside>
</div>
