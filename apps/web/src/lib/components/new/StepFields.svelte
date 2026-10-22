<script lang="ts">
    /*
     * ステップ 3。紙の上に欄を置き、それぞれを自分か相手に割り当てる（SPEC §8.2、§3.8）。
     * 欄は紙に対する %（左上が原点）で持ち、Doc を作るときに q の矩形にする
     */
    import Circle from "@lucide/svelte/icons/circle"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import Plus from "@lucide/svelte/icons/plus"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import X from "@lucide/svelte/icons/x"
    import { FieldType, Party, type PercentRect } from "@printhash/bsc"
    import SheetFieldView from "#lib/components/doc/SheetField.svelte"
    import type { SheetFieldData } from "#lib/components/doc/sheet.js"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass } from "#lib/components/ui/styles.js"
    import { keyboardRect, minPercentForPage } from "#lib/contract/field-geometry.js"
    import { previewRenderInput } from "#lib/contract/render-input.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import {
        createDraftField,
        type DraftField,
        draftFieldRectQ,
        draftPreviewContract,
        FONT_SIZE_CHOICES_QQ,
        fieldCounts,
        fieldsProblems,
        removeDraftField,
        updateDraftField,
    } from "#lib/new/draft.js"
    import { updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import DraftPreview from "./DraftPreview.svelte"

    type Kind = "signature" | "stamp" | "text" | "date"
    type Assignee = "issuer" | "counterparty"

    const f = $derived(i18n.t.newContract.fields)
    const draft = $derived(newContract.draft)
    const pdf = $derived(draft.pdf)
    const fields = $derived(draft.fields)

    let selectedId = $state<string | null>(null)
    let currentPage = $state(1)
    let kind = $state<Kind>("signature")
    let assignee = $state<Assignee>("issuer")

    const typeOf: Record<Kind, FieldType> = {
        signature: FieldType.Signature,
        stamp: FieldType.Stamp,
        text: FieldType.Text,
        date: FieldType.Date,
    }
    const kindOf = (type: FieldType): Kind =>
        type === FieldType.Signature ? "signature" : type === FieldType.Stamp ? "stamp" : type === FieldType.Text ? "text" : "date"
    const assigneeOf = (party: Party): Assignee => (party === Party.Issuer ? "issuer" : "counterparty")
    const assigneeName = (value: Assignee) => (value === "issuer" ? i18n.t.assignee.self : i18n.t.assignee.other)
    const fieldName = (field: DraftField) => field.label || i18n.t.fieldType[kindOf(field.type)]

    const previewInput = $derived.by(() => {
        const key = session.key
        if (!pdf || !key) return null
        return previewRenderInput(
            draftPreviewContract(pdf, { title: pdf.fileName, issuerPub33: key.pub33, locale: newContract.docLocale }),
        )
    })

    function add(page: number, xPct: number, yPct: number) {
        if (!pdf) return
        const field = createDraftField(pdf.pages, {
            type: typeOf[kind],
            assignee: assignee === "issuer" ? Party.Issuer : Party.Counterparty,
            page,
            xPct,
            yPct,
        })
        if (!field) return
        updateDraft((d) => ({ ...d, fields: [...d.fields, field] }))
        selectedId = field.id
    }

    function patch(id: string, p: Partial<Omit<DraftField, "id" | "type">>) {
        updateDraft((d) => updateDraftField(d, id, p))
    }

    function remove(id: string) {
        updateDraft((d) => removeDraftField(d, id))
        if (selectedId === id) selectedId = null
    }

    function select(field: DraftField) {
        selectedId = field.id
        currentPage = field.page
    }

    /* ドラッグで移動と大きさの変更をする。座標は紙に対する % で持つ */
    function startDrag(event: PointerEvent, field: DraftField, mode: "move" | "resize") {
        if (event.button !== 0) return
        const sheet = (event.currentTarget as HTMLElement).closest(".paper-sheet")
        if (!sheet) return
        event.stopPropagation()
        event.preventDefault()
        const box = sheet.getBoundingClientRect()
        const start = { x: event.clientX, y: event.clientY, rect: field.rect }
        selectedId = field.id

        const move = (e: PointerEvent) => {
            const dx = ((e.clientX - start.x) / box.width) * 100
            const dy = ((e.clientY - start.y) / box.height) * 100
            const r = start.rect
            const rect: PercentRect =
                mode === "move"
                    ? { ...r, xPct: r.xPct + dx, yPct: r.yPct + dy }
                    : { ...r, widthPct: r.widthPct + dx, heightPct: r.heightPct + dy }
            patch(field.id, { rect })
        }
        const up = () => {
            window.removeEventListener("pointermove", move)
            window.removeEventListener("pointerup", up)
        }
        window.addEventListener("pointermove", move)
        window.addEventListener("pointerup", up)
    }

    /* 選択中の欄を矢印キーで動かす。Alt では大きさを変える。入力欄に文字を打っているときは邪魔しない */
    function onkeydown(event: KeyboardEvent) {
        if (!selectedId || !pdf) return
        const tag = (event.target as HTMLElement | null)?.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
        const target = fields.find((item) => item.id === selectedId)
        const page = target ? pdf.pages[target.page - 1] : undefined
        if (!target || !page) return
        if (event.key === "Escape") {
            selectedId = null
            return
        }
        const { minWPct, minHPct } = minPercentForPage(page)
        const rect = keyboardRect(target.rect, event.key, event.shiftKey, event.altKey, minWPct, minHPct)
        if (!rect) return
        event.preventDefault()
        patch(target.id, { rect })
    }

    /* 位置と大きさを pt で受け取り、% に直す */
    function setGeometry(field: DraftField, key: "xPct" | "yPct" | "widthPct" | "heightPct", raw: string) {
        const page = pdf?.pages[field.page - 1]
        const value = Number(raw)
        if (!page || !Number.isFinite(value)) return
        const size = key === "xPct" || key === "widthPct" ? page.w_q / 10 : page.h_q / 10
        patch(field.id, { rect: { ...field.rect, [key]: (value / size) * 100 } })
    }

    function pt(field: DraftField, key: "xPct" | "yPct" | "widthPct" | "heightPct"): number {
        const page = pdf?.pages[field.page - 1]
        if (!page) return 0
        const size = key === "xPct" || key === "widthPct" ? page.w_q / 10 : page.h_q / 10
        return Math.round((field.rect[key] / 100) * size)
    }

    const counts = $derived(fieldCounts(fields))
    const problemCodes = $derived(fieldsProblems(draft))
    const ruleIssuer = $derived(!problemCodes.includes("NO_ISSUER_SIGNATURE"))
    const ruleCounterparty = $derived(!problemCodes.includes("NO_COUNTERPARTY_SIGNATURE"))
    /* 署名欄の条件は「次へ進む条件」で見せるので、ここでは残りの問題だけを出す */
    const problems = $derived(
        problemCodes
            .filter((code) => code !== "NO_ISSUER_SIGNATURE" && code !== "NO_COUNTERPARTY_SIGNATURE")
            .map((code) => f.problems[code]),
    )
    const badIds = $derived(new Set(fields.filter((field) => pdf && draftFieldRectQ(pdf.pages, field) === null).map((x) => x.id)))

    function sheetData(field: DraftField): SheetFieldData {
        return { kind: kindOf(field.type), assignee: assigneeOf(field.assignee), label: fieldName(field), required: field.required }
    }
</script>

<svelte:window {onkeydown} />

{#snippet overlay(page: number)}
    {#each fields.filter((field) => field.page === page) as field (field.id)}
        <div
            class="absolute"
            style:left="{field.rect.xPct}%"
            style:top="{field.rect.yPct}%"
            style:width="{field.rect.widthPct}%"
            style:height="{field.rect.heightPct}%"
        >
            {@render fieldView(field)}
        </div>
    {/each}
{/snippet}

{#snippet fieldView(field: DraftField)}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div
        class="relative size-full touch-none cursor-move"
        onpointerdown={(event) => startDrag(event, field, "move")}
        onclick={(event) => event.stopPropagation()}
    >
        <SheetFieldView field={sheetData(field)} selected={selectedId === field.id} />
        {#if badIds.has(field.id)}
            <span class="pointer-events-none absolute inset-0 rounded-[2px] ring-1 ring-danger"></span>
        {/if}
        {#if selectedId === field.id}
            <span
                class="absolute -right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-[1px] border border-sheet bg-sheet-ink"
                onpointerdown={(event) => startDrag(event, field, "resize")}
                aria-label={i18n.t.fields.resize(fieldName(field))}
                role="presentation"
            ></span>
        {/if}
    </div>
{/snippet}

<div class="grid gap-8">
    <section class="min-w-0 space-y-3">
        {#if pdf && previewInput}
            <DraftPreview {pdf} input={previewInput} bind:page={currentPage} {overlay} onplace={add} />
        {/if}
    </section>

    <aside class="space-y-5">
        <!-- 置く欄の種類と記入する人 -->
        <div class="{cardClass} space-y-4 p-4">
            <div class="space-y-1.5">
                <p class="text-[12.5px] font-medium text-ink-2">{f.typeLabel}</p>
                <Segmented
                    bind:value={kind}
                    label={f.typeLabel}
                    size="sm"
                    options={(["signature", "stamp", "text", "date"] as const).map((value) => ({
                        value,
                        label: i18n.t.fieldType[value],
                    }))}
                />
            </div>
            <div class="space-y-1.5">
                <p class="text-[12.5px] font-medium text-ink-2">{f.assigneeLabel}</p>
                <Segmented
                    bind:value={assignee}
                    label={f.assigneeLabel}
                    size="sm"
                    options={[
                        { value: "issuer", label: i18n.t.assignee.self },
                        { value: "counterparty", label: i18n.t.assignee.other },
                    ]}
                />
            </div>
            <Button
                variant="secondary"
                size="sm"
                class="h-auto! w-full justify-start py-2 text-left whitespace-normal!"
                onclick={() => add(currentPage, 50, 50)}
            >
                <Plus class="size-4 shrink-0" />{f.addHere(i18n.t.fieldType[kind], assigneeName(assignee))}
            </Button>
        </div>

        <!-- 選択中の欄 -->
        {#each fields as field (field.id)}
            {#if field.id === selectedId}
                <section class="{cardClass} space-y-4 border-ink/40 p-4" aria-labelledby="selected-field">
                    <div class="flex items-center justify-between gap-2">
                        <h2 id="selected-field" class="text-[14px] font-semibold">{f.selectedTitle}</h2>
                        <button
                            type="button"
                            class="grid size-7 place-items-center rounded-sm text-ink-3 hover:bg-sunken hover:text-ink"
                            aria-label={f.deselect}
                            onclick={() => (selectedId = null)}
                        >
                            <X class="size-4" />
                        </button>
                    </div>
                    <p class="text-[13px] text-ink-2">
                        <span class={field.assignee === Party.Issuer ? "text-accent" : "text-note"}
                            >{assigneeName(assigneeOf(field.assignee))}</span
                        >
                        <span class="text-ink-3">·</span>
                        {i18n.t.fieldType[kindOf(field.type)]}
                        <span class="text-ink-3">·</span>
                        <span class="font-mono text-[12px]">{i18n.t.pdf.page(field.page, pdf?.pages.length ?? 1)}</span>
                    </p>
                    <Segmented
                        size="sm"
                        label={f.assigneeLabel}
                        bind:value={
                            () => assigneeOf(field.assignee),
                            (v) => patch(field.id, { assignee: v === "issuer" ? Party.Issuer : Party.Counterparty })
                        }
                        options={[
                            { value: "issuer", label: i18n.t.assignee.self },
                            { value: "counterparty", label: i18n.t.assignee.other },
                        ]}
                    />
                    <Checkbox
                        label={f.required}
                        bind:checked={() => field.required, (v) => patch(field.id, { required: v })}
                    />
                    <Field label={f.label} for="field-label">
                        <input
                            id="field-label"
                            class={inputClass}
                            value={field.label}
                            oninput={(event) => patch(field.id, { label: event.currentTarget.value })}
                            placeholder={f.labelPlaceholder}
                        />
                    </Field>
                    {#if field.type === FieldType.Text || field.type === FieldType.Date}
                        <Field label={f.fontSize} for="field-font">
                            <select
                                id="field-font"
                                class={inputClass}
                                value={String(field.fontSize_qq)}
                                onchange={(event) => patch(field.id, { fontSize_qq: Number(event.currentTarget.value) })}
                            >
                                {#each FONT_SIZE_CHOICES_QQ as qq (qq)}
                                    <option value={String(qq)}>{qq === 0 ? f.fontAuto : f.fontPt(qq / 4)}</option>
                                {/each}
                            </select>
                        </Field>
                    {/if}
                    <fieldset class="space-y-1.5">
                        <legend class="text-[13px] font-medium">{f.geometry}</legend>
                        <div class="grid grid-cols-4 gap-2">
                            {#each [["xPct", f.geoLeft], ["yPct", f.geoTop], ["widthPct", f.geoWidth], ["heightPct", f.geoHeight]] as const as [key, name] (key)}
                                <label class="space-y-1">
                                    <span class="block text-[11.5px] text-ink-3">{name}</span>
                                    <input
                                        type="number"
                                        inputmode="numeric"
                                        class="{inputClass} h-9 px-2 font-mono text-[13px]"
                                        value={pt(field, key)}
                                        onchange={(event) => setGeometry(field, key, event.currentTarget.value)}
                                    />
                                </label>
                            {/each}
                        </div>
                    </fieldset>
                    <Button variant="danger" size="sm" onclick={() => remove(field.id)}>
                        <Trash2 class="size-3.5" />{f.remove}
                    </Button>
                </section>
            {/if}
        {/each}

        <!-- 欄の一覧 -->
        <section class="space-y-2">
            <div class="flex items-baseline justify-between gap-2">
                <h2 class="text-[14px] font-semibold">{f.listTitle}</h2>
                <p class="font-mono text-[12px] text-ink-3">{f.counts(counts.issuer, counts.counterparty)}</p>
            </div>
            {#if fields.length > 0}
                <ul class="divide-y divide-rule overflow-hidden rounded-md border border-rule bg-surface">
                    {#each fields as field (field.id)}
                        <li>
                            <button
                                type="button"
                                onclick={() => select(field)}
                                aria-label={i18n.t.fields.select(fieldName(field))}
                                aria-pressed={selectedId === field.id}
                                class="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-sunken {selectedId ===
                                field.id
                                    ? 'bg-sunken'
                                    : ''}"
                            >
                                <span
                                    class="size-2.5 shrink-0 rounded-full {field.assignee === Party.Issuer ? 'bg-accent' : 'bg-note'}"
                                    aria-hidden="true"
                                ></span>
                                <span class="min-w-0 flex-1 truncate text-[13px]">{fieldName(field)}</span>
                                <span class="text-[11.5px] text-ink-3">{i18n.t.fieldType[kindOf(field.type)]}</span>
                                <span class="w-6 text-right font-mono text-[11px] text-ink-3">p{field.page}</span>
                                <span class="w-8 text-right text-[11px] {field.required ? 'text-ink-2' : 'text-ink-3'}"
                                    >{field.required ? i18n.t.fields.required : i18n.t.fields.optional}</span
                                >
                            </button>
                        </li>
                    {/each}
                </ul>
            {/if}
        </section>

        <!-- 次へ進む条件 -->
        <section class="space-y-2 border-t border-rule pt-4">
            <ul class="space-y-1.5">
                {#each [[ruleIssuer, f.ruleIssuer], [ruleCounterparty, f.ruleCounterparty]] as const as [met, text] (text)}
                    <li class="flex items-center gap-2 text-[13px] text-ink">
                        {#if met}<CircleCheck class="size-4 shrink-0 text-ok" />{:else}<Circle class="size-4 shrink-0 text-ink-3" />{/if}
                        <span class="flex-1">{text}</span>
                    </li>
                {/each}
            </ul>
            {#each problems as problem (problem)}
                <Notice tone="danger" icon={TriangleAlert}>{problem}</Notice>
            {/each}
        </section>
    </aside>
</div>
