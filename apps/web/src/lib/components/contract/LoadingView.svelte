<script lang="ts">
    /*
     * 契約を開いている間の段階表示。終わった段にチェックを付けて縦に並べ、経過秒数を添える。
     * モックなので、段を一定の間隔で進めて最後の描画の段で止める。
     */
    import Check from "@lucide/svelte/icons/check"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RadioTower from "@lucide/svelte/icons/radio-tower"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, eyebrowClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { txid, propagating = false }: { txid: string; propagating?: boolean } = $props()

    const t = $derived(i18n.t)
    const order = ["fetch", "decrypt", "verify", "font", "render"] as const

    let elapsed = $state(0)
    /* 各段が終わった時点の経過時間。まだ終わっていない段は undefined */
    let doneAt = $state<number[]>([])

    $effect(() => {
        // 伝播待ちのあいだは取得の段から進めない。ここで読むので切り替えると最初からやり直す
        const limit = propagating ? 0 : order.length - 1
        const started = performance.now()
        elapsed = 0
        doneAt = []
        const timer = setInterval(() => {
            elapsed = (performance.now() - started) / 1000
            if (doneAt.length < limit && elapsed > (doneAt.length + 1) * 1.3) doneAt = [...doneAt, elapsed]
        }, 100)
        return () => clearInterval(timer)
    })

    const seconds = (value: number) => (i18n.locale === "ja" ? `${value.toFixed(1)} 秒` : `${value.toFixed(1)} s`)
</script>

<section class="mx-auto max-w-xl px-4 py-14 sm:px-6 sm:py-20" aria-busy="true">
    <p class={eyebrowClass}>{t.contractPage.eyebrow}</p>
    <h1 class="{pageTitleClass} mt-2">{t.contractPage.loadingTitle}</h1>
    <HashStrip value={txid} class="mt-3 text-[12px] text-ink-3" />

    <div class="{cardClass} mt-8 p-5 sm:p-6">
        {#if propagating}
            <p class="mb-5 flex items-start gap-2.5 text-[13px] text-ink">
                <RadioTower class="mt-0.5 size-4 shrink-0" />{t.contractPage.notFoundRecent}
            </p>
        {/if}
        <ol class="space-y-1" aria-live="polite">
            {#each order as stage, index (stage)}
                {@const finishedAt = doneAt[index]}
                {@const active = index === doneAt.length}
                <li
                    class="flex items-center gap-3 rounded-md px-2 py-2 {active ? 'bg-hover' : ''}"
                    aria-current={active ? "step" : undefined}
                >
                    <span
                        class="grid size-6 shrink-0 place-items-center rounded-full border {finishedAt !== undefined
                            ? 'border-transparent text-ink-3'
                            : active
                              ? 'border-ink text-ink'
                              : 'border-rule-strong text-ink-3'}"
                    >
                        {#if finishedAt !== undefined}
                            <Check class="size-3.5" />
                        {:else if active}
                            <LoaderCircle class="size-3.5 animate-spin" />
                        {:else}
                            <span class="font-mono text-[10.5px]">{index + 1}</span>
                        {/if}
                    </span>
                    <span class="flex-1 text-[14px] {finishedAt === undefined && !active ? 'text-ink-3' : 'text-ink'}"
                        >{t.pdf.stages[stage]}</span
                    >
                    <span class="font-mono text-[12px] text-ink-3 tabular-nums">
                        {#if finishedAt !== undefined}
                            {seconds(finishedAt - (doneAt[index - 1] ?? 0))}
                        {:else if active}
                            {seconds(elapsed - (doneAt[index - 1] ?? 0))}
                        {/if}
                    </span>
                </li>
            {/each}
        </ol>
        <p class="mt-4 border-t border-rule pt-3 text-right font-mono text-[12px] text-ink-3 tabular-nums">
            {seconds(elapsed)}
        </p>
    </div>
</section>
