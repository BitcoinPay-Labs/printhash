<script lang="ts" generics="T extends string">
    /*
     * UI の確認用。ページの状態を ?state= で切り替える小さなパネル。
     * 状態の名前とグループの名前は、辞書の dev から引く
     */
    import SlidersHorizontal from "@lucide/svelte/icons/sliders-horizontal"
    import X from "@lucide/svelte/icons/x"
    import { goto } from "$app/navigation"
    import { page } from "$app/state"
    import { i18n, type StateGroup } from "#lib/i18n.svelte.js"

    let {
        states,
        labels,
        param = "state",
        title,
        class: className = "left-4",
    }: {
        states: { value: T; group?: StateGroup }[]
        labels: Record<string, string>
        param?: string
        title: string
        /* 位置。同じページに 2 つ出すときに左右へ分ける */
        class?: string
    } = $props()

    let open = $state(false)
    const current = $derived(page.url.searchParams.get(param) ?? states[0]?.value)
    const groups = $derived.by(() => {
        const map = new Map<string, typeof states>()
        for (const state of states) map.set(state.group ?? "", [...(map.get(state.group ?? "") ?? []), state])
        return [...map.entries()]
    })

    function select(value: T) {
        const url = new URL(page.url.href)
        url.searchParams.set(param, value)
        goto(url, { replace: true, reset: false })
    }
</script>

<div class="fixed bottom-4 z-40 print:hidden {className}">
    {#if open}
        <div class="w-[260px] overflow-hidden rounded-lg border border-ink/20 bg-ink text-paper shadow-2">
            <div class="flex items-center justify-between border-b border-paper/15 px-3 py-2">
                <p class="font-mono text-[10.5px] tracking-[0.16em] text-paper/70 uppercase">{i18n.t.dev.title} · {title}</p>
                <button type="button" onclick={() => (open = false)} aria-label={i18n.t.common.close} class="text-paper/70 hover:text-paper">
                    <X class="size-4" />
                </button>
            </div>
            <div class="max-h-[60vh] overflow-y-auto p-1.5">
                {#each groups as [group, items] (group)}
                    <div class="mb-1">
                        {#if group}<p class="px-2 pt-2 pb-1 text-[10.5px] text-paper/50">{i18n.t.dev.groups[group as StateGroup]}</p>{/if}
                        {#each items as state (state.value)}
                            <button
                                type="button"
                                onclick={() => select(state.value)}
                                class="block w-full rounded-sm px-2 py-1.5 text-left text-[12.5px] transition-colors {current ===
                                state.value
                                    ? 'bg-accent text-white'
                                    : 'text-paper/85 hover:bg-paper/10'}">{labels[state.value] ?? state.value}</button
                            >
                        {/each}
                    </div>
                {/each}
            </div>
        </div>
    {:else}
        <button
            type="button"
            onclick={() => (open = true)}
            class="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-3.5 text-[12.5px] font-medium text-paper shadow-2 hover:bg-ink-2"
        >
            <SlidersHorizontal class="size-3.5" />{i18n.t.dev.toggle}
        </button>
    {/if}
</div>
