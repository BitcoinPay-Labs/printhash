<script lang="ts">
    /*
     * 契約の一覧を帳簿のように罫線で区切って見せる。PC では表、スマホでは 1 件ずつのカードにする。
     * 状態の更新はモックで、1 件ずつ進むように見せるだけにしている。
     */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FilePlus from "@lucide/svelte/icons/file-plus"
    import HardDrive from "@lucide/svelte/icons/hard-drive"
    import RefreshCw from "@lucide/svelte/icons/refresh-cw"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { cardClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type ContractSummary, shortHash } from "#lib/mock/data.js"
    import type { RefreshView } from "./mock.js"

    let {
        items,
        refresh = $bindable(),
        canCreate = true,
        onforget,
    }: {
        items: ContractSummary[]
        refresh: RefreshView
        canCreate?: boolean
        onforget: (txid: string) => void
    } = $props()

    const d = $derived(i18n.t.dashboard)
    const s = $derived(i18n.t.status)
    const ja = $derived(i18n.locale === "ja")
    const id = $props.id()

    /* 6 承認以上は確定として更新を省く。完了の文言の件数もここから出す */
    const FINAL_CONFIRMATIONS = 6
    const skipped = $derived(items.filter((item) => item.confirmations >= FINAL_CONFIRMATIONS).length)
    const targets = $derived(items.length - skipped)
    const failed = $derived(Math.min(1, targets))

    const dateFormat = $derived(
        new Intl.DateTimeFormat(ja ? "ja-JP" : "en-US", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Asia/Tokyo",
        }),
    )

    let timer: ReturnType<typeof setInterval> | undefined

    function startRefresh() {
        clearInterval(timer)
        refresh = { kind: "running", done: 0 }
        timer = setInterval(() => {
            if (refresh.kind !== "running") return clearInterval(timer)
            if (refresh.done + 1 >= targets) {
                clearInterval(timer)
                refresh = { kind: "done" }
            } else {
                refresh = { kind: "running", done: refresh.done + 1 }
            }
        }, 700)
    }

    function stopRefresh() {
        clearInterval(timer)
        refresh = { kind: "idle" }
    }

    $effect(() => () => clearInterval(timer))

    let forgetting = $state<ContractSummary | null>(null)

    function confirmForget() {
        if (forgetting) onforget(forgetting.txid)
        forgetting = null
    }

    function finality(confirmations: number) {
        if (confirmations === 0) return { label: s.finality.unconfirmed, final: false }
        if (confirmations >= FINAL_CONFIRMATIONS) return { label: s.final, final: true }
        return { label: s.provisional, final: false }
    }
</script>

{#snippet confirmationsCell(item: ContractSummary)}
    {@const f = finality(item.confirmations)}
    <span class="font-mono text-[12.5px] tabular-nums text-ink">{s.confirmations(item.confirmations)}</span>
    <span class="mt-0.5 flex items-center gap-1 text-[11.5px] {f.final ? 'text-ok' : 'text-ink-3'}">
        {#if f.final}<CircleCheck class="size-3" />{/if}{f.label}
    </span>
{/snippet}

{#snippet updatedCell(item: ContractSummary)}
    <time datetime={item.updatedAt} class="font-mono text-[12px] tabular-nums text-ink-2">
        {dateFormat.format(new Date(item.updatedAt))}
    </time>
{/snippet}

{#snippet forgetButton(item: ContractSummary, withLabel: boolean)}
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
        {#if items.length > 0 && refresh.kind !== "running"}
            <Button variant="secondary" size="sm" onclick={startRefresh}>
                <RefreshCw class="size-3.5" />{d.refreshAll}
            </Button>
        {/if}
    </header>

    {#if refresh.kind === "running"}
        {@const current = Math.min(refresh.done + 1, targets)}
        <div class="flex items-center gap-3 border-b border-rule px-4 py-2.5 sm:px-5" role="status">
            <RefreshCw class="size-3.5 shrink-0 animate-spin text-ai" />
            <div class="min-w-0 flex-1">
                <p class="text-[13px] text-ink">{d.refreshing(current, targets)}</p>
                <div class="mt-1.5 h-1 overflow-hidden rounded-full bg-rule" aria-hidden="true">
                    <div
                        class="h-full rounded-full bg-ai transition-[width] duration-500"
                        style:width="{targets ? (refresh.done / targets) * 100 : 0}%"
                    ></div>
                </div>
            </div>
            <Button variant="ghost" size="sm" onclick={stopRefresh}>{d.refreshStop}</Button>
        </div>
    {:else if refresh.kind === "done"}
        <div class="border-b border-rule px-4 py-2.5 sm:px-5">
            <Notice tone="ok" icon={CircleCheck} class="border-0 bg-transparent px-0 py-0 text-[13px]">
                {d.refreshDone(targets - failed, skipped, failed)}
            </Notice>
        </div>
    {/if}

    {#if items.length === 0}
        <!-- 空であることは書かず、最初の操作だけを置く -->
        <div class="grid place-items-center px-6 py-20">
            {#if canCreate}
                <Button href="/new" variant="secondary"><FilePlus class="size-4" />{i18n.t.newContract.upload.choose}</Button>
            {:else}
                <FilePlus class="size-5 text-ink-3" />
            {/if}
        </div>
    {:else}
        <!-- PC は表にして列で比べやすくする -->
        <table class="hidden w-full border-collapse text-left md:table">
            <thead>
                <tr class="border-b border-rule text-[11.5px] text-ink-3">
                    <th scope="col" class="w-12 py-2 pr-2 pl-5 font-medium">No.</th>
                    <th scope="col" class="py-2 pr-4 font-medium">{d.listTitle}</th>
                    <th scope="col" class="py-2 pr-4 font-medium">{ja ? "状態" : "Status"}</th>
                    <th scope="col" class="py-2 pr-4 font-medium">{d.role}</th>
                    <th scope="col" class="py-2 pr-4 font-medium">{ja ? "承認" : "Confs"}</th>
                    <th scope="col" class="py-2 pr-4 font-medium">{d.updated}</th>
                    <th scope="col" class="py-2 pr-5"><span class="sr-only">{d.openContract}</span></th>
                </tr>
            </thead>
            <tbody>
                {#each items as item, index (item.txid)}
                    <tr class="border-b border-rule align-top transition-colors last:border-b-0 hover:bg-hover">
                        <td class="py-3.5 pr-2 pl-5 font-mono text-[12px] tabular-nums text-ink-3">
                            {String(index + 1).padStart(2, "0")}
                        </td>
                        <td class="w-full max-w-0 py-3.5 pr-4">
                            <a href="/c#{item.txid}" class="block truncate text-[14px] font-medium text-ink hover:underline" title={item.title}>
                                {item.title}
                            </a>
                            <span class="hash mt-0.5 block text-[12px] text-ink-3" title={item.txid}>{shortHash(item.txid)}</span>
                        </td>
                        <td class="py-3.5 pr-4"><StatusBadge status={item.status} /></td>
                        <td class="py-3.5 pr-4 text-[13px] whitespace-nowrap text-ink-2">{s.role[item.role]}</td>
                        <td class="py-3.5 pr-4 whitespace-nowrap">{@render confirmationsCell(item)}</td>
                        <td class="py-3.5 pr-4 whitespace-nowrap">{@render updatedCell(item)}</td>
                        <td class="py-2.5 pr-4 text-right whitespace-nowrap">
                            <a href="/c#{item.txid}" class={textActionClass}>{d.openContract}<ArrowRight class="size-3.5" /></a>
                            {@render forgetButton(item, false)}
                        </td>
                    </tr>
                {/each}
            </tbody>
        </table>

        <!-- スマホは 1 件ずつのカードにして、横にはみ出さないようにする -->
        <ol class="md:hidden">
            {#each items as item, index (item.txid)}
                <li class="border-b border-rule px-4 py-4 last:border-b-0">
                    <div class="flex items-start gap-3">
                        <span class="pt-0.5 font-mono text-[11.5px] tabular-nums text-ink-3">{String(index + 1).padStart(2, "0")}</span>
                        <div class="min-w-0 flex-1">
                            <a href="/c#{item.txid}" class="block text-[14.5px] leading-snug font-medium text-ink">{item.title}</a>
                            <span class="hash mt-1 block text-[12px] text-ink-3" title={item.txid}>{shortHash(item.txid)}</span>
                            <div class="mt-2.5"><StatusBadge status={item.status} /></div>
                            <dl class="mt-3 grid grid-cols-3 gap-x-3 border-t border-dashed border-rule pt-2.5">
                                <div>
                                    <dt class="text-[11px] text-ink-3">{d.role}</dt>
                                    <dd class="mt-0.5 text-[12.5px] text-ink-2">{s.role[item.role]}</dd>
                                </div>
                                <div>
                                    <dt class="text-[11px] text-ink-3">{ja ? "承認" : "Confs"}</dt>
                                    <dd class="mt-0.5">{@render confirmationsCell(item)}</dd>
                                </div>
                                <div class="min-w-0">
                                    <dt class="text-[11px] text-ink-3">{d.updated}</dt>
                                    <dd class="mt-0.5 leading-tight">{@render updatedCell(item)}</dd>
                                </div>
                            </dl>
                            <div class="mt-3 -ml-2 flex flex-wrap items-center gap-1">
                                <a href="/c#{item.txid}" class={textActionClass}>{d.openContract}<ArrowRight class="size-3.5" /></a>
                                {@render forgetButton(item, true)}
                            </div>
                        </div>
                    </div>
                </li>
            {/each}
        </ol>
    {/if}

    <footer class="border-t border-rule px-4 py-3 sm:px-5">
        <p class="flex items-center gap-1.5 text-[12px] text-ink-3">
            <HardDrive class="size-3.5" />{d.localOnly}
        </p>
    </footer>
</section>

<Dialog open={forgetting !== null} onclose={() => (forgetting = null)} title={d.forget} width="sm">
    {#if forgetting}
        <p class="text-[14px] font-medium text-ink">{forgetting.title}</p>
        <p class="hash mt-1 text-[12px] text-ink-3">{shortHash(forgetting.txid)}</p>
    {/if}
    <p class="mt-4 text-[13px] leading-relaxed text-ink">{d.forgetConfirm.replace(/^[^？?]*[？?]\s*/, "")}</p>
    <div class="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onclick={() => (forgetting = null)}>{i18n.t.common.cancel}</Button>
        <Button variant="danger" onclick={confirmForget}><Trash2 class="size-4" />{d.forget}</Button>
    </div>
</Dialog>
