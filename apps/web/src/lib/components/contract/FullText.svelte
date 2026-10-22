<script lang="ts">
    /* 全文ビュー。ページごとのテキスト行と、欄ごとの記入値を当事者別に並べる */
    import { type Doc, FieldType, type Fill, Party } from "@printhash/bsc"
    import { type FullTextField, fullTextFields, fullTextPages } from "#lib/contract/full-text.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { doc, counterpartyFills = [] }: { doc: Pick<Doc, "pages" | "text" | "fields" | "fills">; counterpartyFills?: ReadonlyArray<Fill> } =
        $props()

    const t = $derived(i18n.t)
    const pages = $derived(fullTextPages(doc))
    const fields = $derived(fullTextFields(doc, counterpartyFills))
    const groups = $derived([
        { label: t.fullText.issuerFills, items: fields.filter((f) => f.assignee === Party.Issuer) },
        { label: t.fullText.counterpartyFills, items: fields.filter((f) => f.assignee === Party.Counterparty) },
    ])
    const typeKey = {
        [FieldType.Signature]: "signature",
        [FieldType.Stamp]: "stamp",
        [FieldType.Text]: "text",
        [FieldType.Date]: "date",
    } as const

    function valueText(field: FullTextField) {
        if (field.value === null) return t.fullText.notFilled
        if (field.value.kind === "strokes") return t.fullText.strokesPresent
        return field.value.value
    }
</script>

<div class="rounded-lg border border-rule bg-surface">
    {#each pages as page (page.page)}
        <section class="border-b border-rule px-5 py-5 sm:px-7">
            <h3 class="font-mono text-[11px] tracking-[0.16em] text-ink-3 uppercase">{t.fullText.page(page.page)}</h3>
            {#if page.lines.length === 0}
                <p class="mt-3 text-[13.5px] text-ink-3">{t.fullText.noText}</p>
            {:else}
                <div class="mt-3 space-y-2 font-display text-[14.5px] leading-[1.9] break-words text-ink">
                    {#each page.lines as line, lineIndex (lineIndex)}<p>{line}</p>{/each}
                </div>
            {/if}
        </section>
    {/each}
    {#if fields.length > 0}
        <section class="px-5 py-5 sm:px-7">
            <h3 class="font-mono text-[11px] tracking-[0.16em] text-ink-3 uppercase">{t.fullText.fieldsTitle}</h3>
            <div class="mt-3 grid gap-5 sm:grid-cols-2">
                {#each groups as group (group.label)}
                    <div>
                        <p class="text-[12.5px] font-medium text-ink-2">{group.label}</p>
                        <dl class="mt-1.5 divide-y divide-rule border-y border-rule">
                            {#each group.items as field (field.index)}
                                <div class="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                                    <dt class="min-w-0 text-ink-2">
                                        {field.label || t.fullText.noLabel}
                                        <span class="ml-1 text-[11.5px] text-ink-3">{t.fieldType[typeKey[field.type]]}</span>
                                    </dt>
                                    <dd class="min-w-0 text-right break-words {field.value ? 'text-ink' : 'text-ink-3'}">
                                        {valueText(field)}
                                    </dd>
                                </div>
                            {/each}
                        </dl>
                    </div>
                {/each}
            </div>
        </section>
    {/if}
</div>
