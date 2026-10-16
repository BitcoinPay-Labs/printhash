<script lang="ts">
    /*
     * ステップ 3。紙の上に欄を置き、それぞれを自分か相手に割り当てる。
     * 紙を主役にして左に大きく出し、欄の種類と選択中の欄の編集は右のパネルにまとめる。
     */
    import Circle from "@lucide/svelte/icons/circle"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import Plus from "@lucide/svelte/icons/plus"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import X from "@lucide/svelte/icons/x"
    import { untrack } from "svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import SheetFieldView from "#lib/components/doc/SheetField.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type SheetField, sampleDocument } from "#lib/mock/data.js"
    import { draftFields, PAGE_H, PAGE_W } from "./mock.js"
    import PagePager from "./PagePager.svelte"

    let {
        view,
        canNext = $bindable(false),
        blocker = $bindable<string | null>(null),
    }: { view: string; canNext?: boolean; blocker?: string | null } = $props()

    type Kind = SheetField["kind"]
    type Assignee = SheetField["assignee"]

    const initial = untrack(() => view)
    const f = $derived(i18n.t.newContract.fields)

    const initialFields = (): SheetField[] => {
        if (initial === "empty") return []
        if (initial === "problems") {
            // 自分の署名欄だけがあり、1 つはページからはみ出している
            return [
                { ...(draftFields[0] as SheetField) },
                { ...(draftFields[1] as SheetField), x: 0.88, w: 0.2 },
            ]
        }
        return draftFields.map((field) => ({ ...field }))
    }
    let fields = $state<SheetField[]>(initialFields())
    let selectedId = $state<string | null>(initial === "selected" || initial === "problems" ? "f1" : null)
    let currentPage = $state(initial === "empty" ? 1 : 2)
    let kind = $state<Kind>("signature")
    let assignee = $state<Assignee>("issuer")
    let fontSizes = $state<Record<string, string>>({})
    let nextId = 100

    const defaultSize: Record<Kind, { w: number; h: number }> = {
        signature: { w: 0.32, h: 0.07 },
        text: { w: 0.3, h: 0.035 },
        date: { w: 0.2, h: 0.035 },
        stamp: { w: 0.1, h: 0.07 },
    }

    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
    const assigneeName = (value: Assignee) => (value === "issuer" ? i18n.t.assignee.self : i18n.t.assignee.other)

    function add(point: { x: number; y: number }) {
        const size = defaultSize[kind]
        const field: SheetField = {
            id: `n${nextId++}`,
            kind,
            assignee,
            label: i18n.t.fieldType[kind],
            page: currentPage,
            x: clamp(point.x - size.w / 2, 0, 1 - size.w),
            y: clamp(point.y - size.h / 2, 0, 1 - size.h),
            w: size.w,
            h: size.h,
            required: kind === "signature",
        }
        fields.push(field)
        selectedId = field.id
    }

    function remove(id: string) {
        fields = fields.filter((field) => field.id !== id)
        if (selectedId === id) selectedId = null
    }

    function select(field: SheetField) {
        selectedId = field.id
        currentPage = field.page
    }

    /* ドラッグで移動と大きさの変更をする。座標は紙に対する割合で持つ */
    function startDrag(event: PointerEvent, field: SheetField, mode: "move" | "resize") {
        if (event.button !== 0) return
        const sheet = (event.currentTarget as HTMLElement).closest(".paper-sheet")
        if (!sheet) return
        event.stopPropagation()
        const rect = sheet.getBoundingClientRect()
        const start = { x: event.clientX, y: event.clientY, fx: field.x, fy: field.y, fw: field.w, fh: field.h }
        selectedId = field.id
        const target = fields.find((item) => item.id === field.id)
        if (!target) return

        const move = (e: PointerEvent) => {
            const dx = (e.clientX - start.x) / rect.width
            const dy = (e.clientY - start.y) / rect.height
            if (mode === "move") {
                target.x = clamp(start.fx + dx, 0, 1 - target.w)
                target.y = clamp(start.fy + dy, 0, 1 - target.h)
            } else {
                target.w = clamp(start.fw + dx, 0.03, 1 - target.x)
                target.h = clamp(start.fh + dy, 0.02, 1 - target.y)
            }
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
        if (!selectedId) return
        const tag = (event.target as HTMLElement | null)?.tagName
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
        const target = fields.find((item) => item.id === selectedId)
        if (!target) return
        const step = event.shiftKey ? 10 : 1
        const dx = { ArrowLeft: -step, ArrowRight: step }[event.key] ?? 0
        const dy = { ArrowUp: -step, ArrowDown: step }[event.key] ?? 0
        if (!dx && !dy) {
            if (event.key === "Escape") selectedId = null
            return
        }
        event.preventDefault()
        if (event.altKey) {
            target.w = clamp(target.w + dx / PAGE_W, 0.03, 1 - target.x)
            target.h = clamp(target.h + dy / PAGE_H, 0.02, 1 - target.y)
        } else {
            target.x = clamp(target.x + dx / PAGE_W, 0, 1 - target.w)
            target.y = clamp(target.y + dy / PAGE_H, 0, 1 - target.h)
        }
    }

    function setGeometry(field: SheetField, key: "x" | "y" | "w" | "h", raw: string) {
        const value = Number(raw)
        if (!Number.isFinite(value)) return
        field[key] = value / (key === "x" || key === "w" ? PAGE_W : PAGE_H)
    }

    const issuerCount = $derived(fields.filter((field) => field.assignee === "issuer").length)
    const counterpartyCount = $derived(fields.length - issuerCount)
    const hasSignature = (who: Assignee) =>
        fields.some((field) => field.assignee === who && field.kind === "signature" && field.required)
    const ruleIssuer = $derived(hasSignature("issuer"))
    const ruleCounterparty = $derived(hasSignature("counterparty"))

    /* 署名欄の条件は「次へ進む条件」で見せるので、ここでは残りの問題だけを数える */
    const problems = $derived.by(() => {
        const list: string[] = []
        if (fields.length > 500) list.push(f.problems.TOO_MANY_FIELDS)
        const badRect = fields.some(
            (field) =>
                field.w * PAGE_W < 12 ||
                field.h * PAGE_H < 8 ||
                field.x < 0 ||
                field.y < 0 ||
                field.x + field.w > 1.0001 ||
                field.y + field.h > 1.0001,
        )
        if (badRect) list.push(f.problems.BAD_RECT)
        if (fields.some((field) => [...field.label].length > 100)) list.push(f.problems.LABEL)
        return list
    })
    const badIds = $derived(
        new Set(fields.filter((field) => field.x + field.w > 1.0001 || field.y + field.h > 1.0001).map((field) => field.id)),
    )

    $effect(() => {
        canNext = ruleIssuer && ruleCounterparty && problems.length === 0
        blocker = !ruleIssuer
            ? f.problems.NO_ISSUER_SIGNATURE
            : !ruleCounterparty
              ? f.problems.NO_COUNTERPARTY_SIGNATURE
              : (problems[0] ?? null)
    })

    const fontOptions = ["auto", "8", "9", "10", "11", "12", "14", "16"]
</script>

<svelte:window {onkeydown} />

{#snippet fieldView(field: SheetField)}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="relative size-full touch-none cursor-move" onpointerdown={(event) => startDrag(event, field, "move")}>
        <SheetFieldView {field} selected={selectedId === field.id} />
        {#if badIds.has(field.id)}
            <span class="pointer-events-none absolute inset-0 rounded-[2px] ring-2 ring-danger"></span>
        {/if}
        {#if selectedId === field.id}
            <span
                class="absolute -right-1.5 -bottom-1.5 size-3 cursor-nwse-resize rounded-[1px] border border-sheet bg-sheet-ink"
                onpointerdown={(event) => startDrag(event, field, "resize")}
                aria-label={i18n.t.fields.resize(field.label)}
                role="presentation"
            ></span>
        {/if}
    </div>
{/snippet}

<div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
    <section class="min-w-0 space-y-3">
        <div class="rounded-lg bg-sunken p-3 sm:p-8">
            <div class="mx-auto max-w-[560px]">
                <PaperSheet
                    page={currentPage}
                    title={sampleDocument.title}
                    {fields}
                    {selectedId}
                    onplace={add}
                    onselect={select}
                    field={fieldView}
                />
            </div>
        </div>
        <PagePager bind:page={currentPage} total={sampleDocument.pages} />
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
                    options={(["signature", "text", "date", "stamp"] as const).map((value) => ({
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
                onclick={() => add({ x: 0.5, y: 0.5 })}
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
                        <span class={field.assignee === "issuer" ? "text-shu" : "text-ai"}>{assigneeName(field.assignee)}</span>
                        <span class="text-ink-3">·</span>
                        {i18n.t.fieldType[field.kind]}
                        <span class="text-ink-3">·</span>
                        <span class="font-mono text-[12px]">{i18n.t.pdf.page(field.page, sampleDocument.pages)}</span>
                    </p>
                    <Checkbox label={f.required} bind:checked={field.required} />
                    <Field label={f.label} for="field-label">
                        <input
                            id="field-label"
                            class={inputClass}
                            bind:value={field.label}
                            placeholder={f.labelPlaceholder}
                            maxlength="120"
                        />
                    </Field>
                    {#if field.kind === "text" || field.kind === "date"}
                        <Field label={f.fontSize} for="field-font">
                            <select
                                id="field-font"
                                class={inputClass}
                                value={fontSizes[field.id] ?? "auto"}
                                onchange={(event) => (fontSizes[field.id] = event.currentTarget.value)}
                            >
                                {#each fontOptions as option (option)}
                                    <option value={option}>{option === "auto" ? f.fontAuto : f.fontPt(option)}</option>
                                {/each}
                            </select>
                        </Field>
                    {/if}
                    <fieldset class="space-y-1.5">
                        <legend class="text-[13px] font-medium">{f.geometry}</legend>
                        <div class="grid grid-cols-4 gap-2">
                            {#each [["x", f.geoLeft, PAGE_W], ["y", f.geoTop, PAGE_H], ["w", f.geoWidth, PAGE_W], ["h", f.geoHeight, PAGE_H]] as const as [key, name, scale] (key)}
                                <label class="space-y-1">
                                    <span class="block text-[11.5px] text-ink-3">{name}</span>
                                    <input
                                        type="number"
                                        inputmode="numeric"
                                        class="{inputClass} h-9 px-2 font-mono text-[13px]"
                                        value={Math.round(field[key] * scale)}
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
                <p class="font-mono text-[12px] text-ink-3">{f.counts(issuerCount, counterpartyCount)}</p>
            </div>
            {#if fields.length > 0}
                <ul class="divide-y divide-rule overflow-hidden rounded-md border border-rule bg-surface">
                    {#each fields as field (field.id)}
                        <li>
                            <button
                                type="button"
                                onclick={() => select(field)}
                                aria-label={i18n.t.fields.select(field.label)}
                                aria-pressed={selectedId === field.id}
                                class="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-sunken {selectedId ===
                                field.id
                                    ? 'bg-sunken'
                                    : ''}"
                            >
                                <span
                                    class="size-2.5 shrink-0 rounded-full {field.assignee === 'issuer' ? 'bg-shu' : 'bg-ai'}"
                                    aria-hidden="true"
                                ></span>
                                <span class="min-w-0 flex-1 truncate text-[13px]">{field.label}</span>
                                <span class="text-[11.5px] text-ink-3">{i18n.t.fieldType[field.kind]}</span>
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
            <h2 class="text-[13px] font-semibold text-ink-2">{f.rulesTitle}</h2>
            <ul class="space-y-1.5">
                {#each [[ruleIssuer, f.ruleIssuer], [ruleCounterparty, f.ruleCounterparty]] as const as [met, text] (text)}
                    <li class="flex items-center gap-2 text-[13px] {met ? 'text-ok' : 'text-ink-2'}">
                        {#if met}<CircleCheck class="size-4 shrink-0" />{:else}<Circle class="size-4 shrink-0 text-ink-3" />{/if}
                        <span class="flex-1">{text}</span>
                        <span class="font-mono text-[11px] {met ? 'text-ok' : 'text-ink-3'}">{met ? f.ruleMet : f.ruleUnmet}</span>
                    </li>
                {/each}
            </ul>
            {#each problems as problem (problem)}
                <Notice tone="danger" icon={TriangleAlert}>{problem}</Notice>
            {/each}
        </section>
    </aside>
</div>
