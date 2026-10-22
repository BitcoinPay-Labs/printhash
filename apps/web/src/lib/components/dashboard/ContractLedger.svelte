<script lang="ts">
    /*
     * 契約の一覧を罫線で区切って見せる。どの幅でも 1 件ずつの行にする。
     * 「すべて更新」は押したときだけ、同時に 2 件まで進める（§8.1）
     */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FilePlus from "@lucide/svelte/icons/file-plus"
    import RefreshCw from "@lucide/svelte/icons/refresh-cw"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { cardClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { formatDateTimeMs, shortHash } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type IndexEntry, REFRESH_SKIP_CONFIRMATIONS, TERMINAL_STATUSES } from "#lib/local-index.js"

    let {
        items,
        loading = false,
        progress,
        summary,
        canCreate = true,
        onrefresh,
        onstop,
        onforget,
    }: {
        items: ReadonlyArray<IndexEntry>
        loading?: boolean
        progress: { done: number; total: number } | null
        summary: { updated: number; skipped: number; failed: number } | null
        canCreate?: boolean
        onrefresh: () => void
        onstop: () => void
        onforget: (txid: string) => void
    } = $props()

    const d = $derived(i18n.t.dashboard)
    const s = $derived(i18n.t.status)
    const id = $props.id()

    let forgetting = $state<IndexEntry | null>(null)

    function confirmForget() {
        if (forgetting) onforget(forgetting.txid1)
        forgetting = null
    }

    /* 応答の承認数。応答が無い間は出さない */
    function finality(item: IndexEntry) {
        const confirmations = item.tx2Confirmations
        if (confirmations === undefined) return null
        if (confirmations === 0) return { confirmations, label: s.finality.unconfirmed, final: false }
        if (TERMINAL_STATUSES.has(item.lastStatus) && confirmations >= REFRESH_SKIP_CONFIRMATIONS)
            return { confirmations, label: s.final, final: true }
        return { confirmations, label: s.provisional, final: false }
    }
</script>

{#snippet confirmationsCell(item: IndexEntry)}
    {@const f = finality(item)}
    {#if f}
        <span class="font-mono text-[12.5px] tabular-nums text-ink">{s.confirmations(f.confirmations)}</span>
        <span class="mt-0.5 flex items-center gap-1 text-[11.5px] {f.final ? 'text-ok' : 'text-ink-3'}">
            {#if f.final}<CircleCheck class="size-3" />{/if}{f.label}
        </span>
    {:else}
        <span class="text-[12.5px] text-ink-3">{i18n.t.common.none}</span>
    {/if}
{/snippet}

{#snippet updatedCell(item: IndexEntry)}
    <time datetime={new Date(item.updatedAt).toISOString()} class="font-mono text-[12px] tabular-nums text-ink-2">
        {formatDateTimeMs(item.updatedAt, i18n.tag)}
    </time>
{/snippet}

{#snippet forgetButton(item: IndexEntry, withLabel: boolean)}
    <button
        type="button"
        class="{textActionClass} hover:text-danger"
        aria-label={withLabel ? undefined : `${d.forget}: ${item.title}`}
        title={withLabel ? undefined : d.forget}
        onclick={() => (forgetting = item)}
    >
        <Trash2 class="size-3.5" />{#if withLabel}{d.forget}{/if}
    </button>
{/snippet}

<section class="{cardClass} overflow-hidden" aria-labelledby="{id}-title">
    <header class="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-4 py-3 sm:px-5">
        <div class="flex items-baseline gap-3">
            <h2 id="{id}-title" class={sectionTitleClass}>{d.listTitle}</h2>
            <span class="font-mono text-[12px] tabular-nums text-ink-3">{d.count(items.length)}</span>
        </div>
        {#if items.length > 0 && progress === null}
            <Button variant="secondary" size="sm" onclick={onrefresh}>
                <RefreshCw class="size-3.5" />{d.refreshAll}
            </Button>
        {/if}
    </header>

    {#if progress !== null}
        {@const current = Math.min(progress.done + 1, progress.total)}
        <div class="flex items-center gap-3 border-b border-rule px-4 py-2.5 sm:px-5" role="status">
            <RefreshCw class="size-3.5 shrink-0 animate-spin text-note" />
            <div class="min-w-0 flex-1">
                <p class="text-[13px] text-ink">{d.refreshing(current, progress.total)}</p>
                <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-rule" aria-hidden="true">
                    <div
                        class="h-full rounded-full bg-note transition-[width] duration-500"
                        style:width="{progress.total ? (progress.done / progress.total) * 100 : 0}%"
                    ></div>
                </div>
            </div>
            <Button variant="ghost" size="sm" onclick={onstop}>{d.refreshStop}</Button>
        </div>
    {:else if summary !== null}
        <div class="border-b border-rule px-4 py-2.5 sm:px-5">
            <Notice tone="ok" icon={CircleCheck} class="border-0 bg-transparent px-0 py-0 text-[13px]">
                {d.refreshDone(summary.updated, summary.skipped, summary.failed)}
            </Notice>
        </div>
    {/if}

    {#if loading}
        <div class="grid place-items-center px-6 py-20 text-[13px] text-ink-3" role="status">{i18n.t.common.loading}</div>
    {:else if items.length === 0}
        <!-- 空であることは書かず、最初の操作だけを置く -->
        <div class="grid place-items-center px-6 py-20">
            {#if canCreate}
                <Button href="/new" variant="secondary"><FilePlus class="size-4" />{i18n.t.newContract.upload.choose}</Button>
            {:else}
                <FilePlus class="size-5 text-ink-3" />
            {/if}
        </div>
    {:else}
        <!-- 1 列のページに収まるよう、どの幅でも 1 件ずつの行にする -->
        <ol>
            {#each items as item, index (item.txid1)}
                <li class="border-b border-rule px-4 py-4 last:border-b-0">
                    <div class="flex items-start gap-3">
                        <span class="pt-0.5 font-mono text-[11.5px] tabular-nums text-ink-3">{String(index + 1).padStart(2, "0")}</span>
                        <div class="min-w-0 flex-1">
                            <a href="/c#{item.txid1}" class="block text-[14.5px] leading-snug font-medium text-ink"
                                >{item.title || i18n.t.common.none}</a
                            >
                            <span class="hash mt-1 block text-[12px] text-ink-3" title={item.txid1}>{shortHash(item.txid1)}</span>
                            <div class="mt-2.5"><StatusBadge status={item.lastStatus} /></div>
                            <!-- スマホでは縦に並べ、見出しを左に置く。sm 以上は 3 列にする -->
                            <dl class="mt-3 grid grid-cols-1 gap-y-2 border-t border-dashed border-rule pt-2.5 sm:grid-cols-3 sm:gap-x-3 sm:gap-y-0">
                                <div class="flex items-baseline gap-3 sm:block">
                                    <dt class="w-20 shrink-0 text-[11px] text-ink-3 sm:w-auto">{d.role}</dt>
                                    <dd class="text-[12.5px] text-ink-2 sm:mt-0.5">{s.role[item.role]}</dd>
                                </div>
                                <div class="flex items-baseline gap-3 sm:block">
                                    <dt class="w-20 shrink-0 text-[11px] text-ink-3 sm:w-auto">{d.confirmations}</dt>
                                    <dd class="sm:mt-0.5">{@render confirmationsCell(item)}</dd>
                                </div>
                                <div class="flex min-w-0 items-baseline gap-3 sm:block">
                                    <dt class="w-20 shrink-0 text-[11px] text-ink-3 sm:w-auto">{d.updated}</dt>
                                    <dd class="leading-tight sm:mt-0.5">{@render updatedCell(item)}</dd>
                                </div>
                            </dl>
                            <div class="mt-3 -ml-2 flex flex-wrap items-center gap-1">
                                <a href="/c#{item.txid1}" class={textActionClass}>{d.openContract}<ArrowRight class="size-3.5" /></a>
                                {@render forgetButton(item, true)}
                            </div>
                        </div>
                    </div>
                </li>
            {/each}
        </ol>
    {/if}

</section>

<Dialog open={forgetting !== null} onclose={() => (forgetting = null)} title={d.forget} width="sm">
    {#if forgetting}
        <p class="text-[14px] font-medium text-ink">{forgetting.title}</p>
        <p class="hash mt-1 text-[12px] text-ink-3">{shortHash(forgetting.txid1)}</p>
    {/if}
    <p class="mt-4 text-[13px] leading-relaxed text-ink">{d.forgetConfirm}</p>
    <div class="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onclick={() => (forgetting = null)}>{i18n.t.common.cancel}</Button>
        <Button variant="danger" onclick={confirmForget}><Trash2 class="size-4" />{d.forget}</Button>
    </div>
</Dialog>
