<script lang="ts">
    /* 全文ビュー。ページごとのテキスト行と、欄ごとの記入値を当事者別に並べる */
    import { i18n } from "#lib/i18n.svelte.js"
    import type { SheetField } from "#lib/mock/data.js"
    import { fullTextPages } from "./mock.js"

    let { fields }: { fields: SheetField[] } = $props()

    const t = $derived(i18n.t)
    const groups = $derived([
        { label: t.fullText.issuerFills, items: fields.filter((f) => f.assignee === "issuer") },
        { label: t.fullText.counterpartyFills, items: fields.filter((f) => f.assignee === "counterparty") },
    ])

    function valueOf(field: SheetField) {
        if (!field.filled) return t.fullText.notFilled
        if (field.kind === "signature" || field.kind === "stamp") return t.fullText.strokesPresent
        return field.value ?? t.fullText.notFilled
    }
</script>

<div class="rounded-lg border border-rule bg-surface">
    {#each fullTextPages as lines, index (index)}
        <section class="border-b border-rule px-5 py-5 sm:px-7">
            <h3 class="font-mono text-[11px] tracking-[0.16em] text-ink-3 uppercase">{t.fullText.page(index + 1)}</h3>
            {#if lines.length === 0}
                <p class="mt-3 text-[13.5px] text-ink-3">{t.fullText.noText}</p>
            {:else}
                <div class="mt-3 space-y-2 font-display text-[14.5px] leading-[1.9] text-ink">
                    {#each lines as line, lineIndex (lineIndex)}<p>{line}</p>{/each}
                </div>
            {/if}
        </section>
    {/each}
    <section class="px-5 py-5 sm:px-7">
        <h3 class="font-mono text-[11px] tracking-[0.16em] text-ink-3 uppercase">{t.fullText.fieldsTitle}</h3>
        <div class="mt-3 grid gap-5 sm:grid-cols-2">
            {#each groups as group (group.label)}
                <div>
                    <p class="text-[12.5px] font-medium text-ink-2">{group.label}</p>
                    <dl class="mt-1.5 divide-y divide-rule border-y border-rule">
                        {#each group.items as field (field.id)}
                            <div class="flex items-baseline justify-between gap-3 py-2 text-[13px]">
                                <dt class="min-w-0 text-ink-2">
                                    {field.label || t.fullText.noLabel}
                                    <span class="ml-1 text-[11.5px] text-ink-3">{t.fieldType[field.kind]}</span>
                                </dt>
                                <dd class="shrink-0 text-right {field.filled ? 'text-ink' : 'text-ink-3'}">{valueOf(field)}</dd>
                            </div>
                        {/each}
                    </dl>
                </div>
            {/each}
        </div>
    </section>
</div>
