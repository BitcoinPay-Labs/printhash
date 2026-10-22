<script lang="ts">
    /*
     * ステップ 4。自分に割り当てた欄を記入する（SPEC §8.2、§8.4）。紙の上では自分の欄だけを強調し、記入は下のパネルで行う。
     * 文字は最終の大きさで欄に収まるものだけを、署名と印はベクタの線として受け付ける
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import { type Field as DocField, FieldType, Party, type Stroke } from "@printhash/bsc"
    import { untrack } from "svelte"
    import SheetFieldView from "#lib/components/doc/SheetField.svelte"
    import type { SheetFieldData } from "#lib/components/doc/sheet.js"
    import { cardClass, inputClass, textActionClass } from "#lib/components/ui/styles.js"
    import {
        checkStrokesFill,
        checkTextFill,
        exceedsFillsPointBudget,
        isTextField,
        localDateValue,
        textFillValue,
    } from "#lib/contract/fill-input.js"
    import { previewRenderInput } from "#lib/contract/render-input.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type DraftField, draftFieldRectQ, draftPreviewContract, setDraftFill } from "#lib/new/draft.js"
    import { updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import { TextFit } from "#lib/text-fit.svelte.js"
    import DraftPreview from "./DraftPreview.svelte"
    import SignaturePad from "./SignaturePad.svelte"

    const s = $derived(i18n.t.newContract.sign)
    const fill = $derived(i18n.t.fill)
    const draft = $derived(newContract.draft)
    const pdf = $derived(draft.pdf)
    const textFit = new TextFit()

    const mine = $derived(draft.fields.filter((field) => field.assignee === Party.Issuer))
    let activeId = $state<string | null>(null)
    let currentPage = $state(untrack(() => newContract.draft.fields.find((f) => f.assignee === Party.Issuer)?.page ?? 1))
    /* 文字の欄の入力中の値。下書きには確かめを通ったものだけを入れる */
    let raws = $state<Record<string, string>>(
        untrack(() =>
            Object.fromEntries(
                Object.entries(newContract.draft.fills).flatMap(([id, f]) => (f.kind === "text" ? [[id, f.value]] : [])),
            ),
        ),
    )

    const kindOf = (type: FieldType) =>
        type === FieldType.Signature ? "signature" : type === FieldType.Stamp ? "stamp" : type === FieldType.Text ? "text" : "date"
    const fieldName = (field: DraftField) => field.label || i18n.t.fieldType[kindOf(field.type)]

    function docField(field: DraftField): DocField | null {
        if (!pdf) return null
        const q = draftFieldRectQ(pdf.pages, field)
        if (!q) return null
        return { ...q, type: field.type, assignee: field.assignee, page: field.page, fontSize_qq: field.fontSize_qq, required: field.required, label: field.label }
    }

    function textProblem(field: DraftField, raw: string) {
        const f = docField(field)
        return f ? checkTextFill(f, raw, textFit.fits) : "EMPTY"
    }

    function onText(field: DraftField, raw: string) {
        raws[field.id] = raw
        const ok = textProblem(field, raw) === null
        updateDraft((d) => setDraftFill(d, field.id, ok ? { kind: "text", value: textFillValue(raw) } : null))
    }

    function onStrokes(field: DraftField, strokes: ReadonlyArray<Stroke>) {
        const f = docField(field)
        const ok = f !== null && checkStrokesFill(f, strokes) === null
        updateDraft((d) =>
            setDraftFill(d, field.id, ok ? { kind: "strokes", strokes: strokes.map((st) => st.slice()) } : null),
        )
    }

    /* フォントを読み終えたら、入力済みの文字を確かめ直す */
    $effect(() => {
        void textFit.fits
        untrack(() => {
            for (const field of mine) {
                const raw = raws[field.id]
                if (raw !== undefined && isTextField(field.type)) onText(field, raw)
            }
        })
    })

    const isFilled = (field: DraftField) => field.id in draft.fills
    const required = $derived(mine.filter((field) => field.required))
    const doneCount = $derived(required.filter((field) => isFilled(field)).length)
    const allDone = $derived(doneCount === required.length)
    const tooMany = $derived(
        exceedsFillsPointBudget(
            Object.values(draft.fills).flatMap((f, i) => (f.kind === "strokes" ? [{ fieldIndex: i, kind: "strokes" as const, strokes: f.strokes }] : [])),
        ),
    )

    const previewInput = $derived.by(() => {
        const key = session.key
        if (!pdf || !key) return null
        return previewRenderInput(
            draftPreviewContract(pdf, { title: pdf.fileName, issuerPub33: key.pub33, locale: newContract.docLocale }),
        )
    })

    function sheetData(field: DraftField): SheetFieldData {
        const value = draft.fills[field.id]
        const q = pdf ? draftFieldRectQ(pdf.pages, field) : null
        return {
            kind: kindOf(field.type),
            assignee: field.assignee === Party.Issuer ? "issuer" : "counterparty",
            label: fieldName(field),
            required: field.required,
            filled: value !== undefined,
            ...(value?.kind === "text" ? { value: value.value } : {}),
            ...(value?.kind === "strokes" && q ? { strokes: value.strokes, w_q: q.w_q, h_q: q.h_q } : {}),
        }
    }
</script>

{#snippet overlay(page: number)}
    {#each draft.fields.filter((field) => field.page === page) as field (field.id)}
        <div
            class="absolute"
            style:left="{field.rect.xPct}%"
            style:top="{field.rect.yPct}%"
            style:width="{field.rect.widthPct}%"
            style:height="{field.rect.heightPct}%"
        >
            {#if field.assignee === Party.Issuer}
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                <div
                    class="size-full cursor-pointer rounded-[2px] {activeId === field.id
                        ? 'ring-1 ring-sheet-ink ring-offset-1 ring-offset-sheet'
                        : ''}"
                    onclick={(event) => {
                        event.stopPropagation()
                        activeId = field.id
                        document.getElementById(`sign-${field.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })
                    }}
                >
                    <SheetFieldView field={sheetData(field)} highlight={activeId === field.id && !isFilled(field)} />
                </div>
            {:else}
                <!-- 相手の欄は触れないので薄く見せる -->
                <div class="pointer-events-none size-full opacity-35"><SheetFieldView field={sheetData(field)} /></div>
            {/if}
        </div>
    {/each}
{/snippet}

<div class="grid gap-8">
    {#if pdf && previewInput}
        <section class="min-w-0 space-y-3" aria-label={s.previewTitle}>
            <DraftPreview {pdf} input={previewInput} bind:page={currentPage} {overlay} />
        </section>
    {/if}

    <aside class="space-y-4">
        <div class="flex items-baseline justify-between gap-3">
            <h2 class="text-[14px] font-semibold">{s.panelTitle}</h2>
            <p class="font-mono text-[12px] {allDone ? 'text-ok' : 'text-ink-3'}">{fill.progress(doneCount, required.length)}</p>
        </div>
        {#if textFit.error}<p class="text-[12.5px] text-ink" role="alert">{fill.fitError}</p>{/if}

        {#each mine as field (field.id)}
            {@const q = pdf ? draftFieldRectQ(pdf.pages, field) : null}
            <!-- 記入欄へのフォーカスでも同じ切り替えが起きるので、クリックはマウスの補助にとどめる -->
            <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
            <section
                id="sign-{field.id}"
                class="{cardClass} space-y-3 p-4 transition-shadow {activeId === field.id ? 'ring-1 ring-ink' : ''}"
                onfocusin={() => {
                    activeId = field.id
                    currentPage = field.page
                }}
                onclick={() => (activeId = field.id)}
            >
                <div class="flex items-center gap-2">
                    {#if isFilled(field)}<CircleCheck class="size-4 shrink-0 text-ok" />{:else}<span
                            class="size-4 shrink-0 rounded-full border border-control"
                        ></span>{/if}
                    <p class="min-w-0 flex-1 truncate text-[13.5px] font-medium">{fieldName(field)}</p>
                    <span class="text-[11.5px] text-ink-3">{i18n.t.fieldType[kindOf(field.type)]}</span>
                    <span class="text-[11.5px] {field.required ? 'text-ink-2' : 'text-ink-3'}"
                        >{field.required ? i18n.t.fields.required : i18n.t.fields.optional}</span
                    >
                </div>
                {#if !isTextField(field.type) && q}
                    {@const value = draft.fills[field.id]}
                    <SignaturePad
                        fieldW_q={q.w_q}
                        fieldH_q={q.h_q}
                        ink={field.type === FieldType.Stamp ? "stamp" : "signature"}
                        bind:strokes={() => (value?.kind === "strokes" ? value.strokes : []), (next) => onStrokes(field, next)}
                        error={tooMany ? fill.tooManyPoints : null}
                    />
                {:else if isTextField(field.type)}
                    {@const raw = raws[field.id] ?? ""}
                    {@const problem = raw.trim() === "" ? null : textProblem(field, raw)}
                    <div class="flex gap-2">
                        <input
                            class="{inputClass} {field.type === FieldType.Date ? 'font-mono' : ''}"
                            placeholder={field.type === FieldType.Date ? fill.datePlaceholder : fill.textPlaceholder}
                            inputmode={field.type === FieldType.Date ? "numeric" : "text"}
                            aria-label={fieldName(field)}
                            aria-invalid={problem && problem !== "FIT_UNAVAILABLE" ? "true" : undefined}
                            value={raw}
                            oninput={(event) => onText(field, event.currentTarget.value)}
                        />
                        {#if field.type === FieldType.Date}
                            <button
                                type="button"
                                class="{textActionClass} h-10 shrink-0 border border-control px-3"
                                onclick={() => onText(field, localDateValue())}>{fill.today}</button
                            >
                        {/if}
                    </div>
                    {#if problem === "FIT_UNAVAILABLE" && !textFit.error}
                        <p class="flex items-center gap-1.5 text-[12px] text-ink-3"><LoaderCircle class="size-3 animate-spin" />{fill.fitLoading}</p>
                    {:else if problem && problem !== "FIT_UNAVAILABLE"}
                        <p class="text-[12.5px] text-ink" role="alert">{fill.textProblems[problem]}</p>
                    {/if}
                {/if}
            </section>
        {/each}
    </aside>
</div>
