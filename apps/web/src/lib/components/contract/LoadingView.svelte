<script lang="ts">
    /*
     * 契約を開いている間の段階表示（SPEC §8.3）。終わった段にチェックを付けて縦に並べ、経過秒数を添える。
     * 取得、復号、検証は判定から、フォントと描画は PDF を作る段から受け取る
     */
    import Check from "@lucide/svelte/icons/check"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RadioTower from "@lucide/svelte/icons/radio-tower"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    export type LoadingStage = "fetch" | "decrypt" | "verify" | "font" | "render"

    let { txid, stage, propagating = false }: { txid: string; stage: LoadingStage; propagating?: boolean } = $props()

    const t = $derived(i18n.t)
    const order: LoadingStage[] = ["fetch", "decrypt", "verify", "font", "render"]
    const current = $derived(order.indexOf(stage))

    let elapsed = $state(0)
    /* 各段が終わった時点の経過時間 */
    let doneAt = $state<number[]>([])
    const started = performance.now()

    $effect(() => {
        const timer = setInterval(() => (elapsed = (performance.now() - started) / 1000), 100)
        return () => clearInterval(timer)
    })

    $effect(() => {
        const index = current
        const now = (performance.now() - started) / 1000
        if (doneAt.length < index) doneAt = [...doneAt, ...Array(index - doneAt.length).fill(now)]
    })

    const seconds = (value: number) => t.common.seconds(value)
</script>

<section class="container-page py-14 sm:py-20" aria-busy="true">
    <h1 class="{pageTitleClass} mt-2">{t.contractPage.loadingTitle}</h1>
    <HashStrip value={txid} class="mt-3 text-[12px] text-ink-3" />

    <div class="{cardClass} mt-8 p-5 sm:p-6">
        {#if propagating}
            <p class="mb-5 flex items-start gap-2.5 text-[13px] text-ink">
                <RadioTower class="mt-0.5 size-4 shrink-0" />{t.contractPage.notFoundRecent}
            </p>
        {/if}
        <ol class="space-y-1" aria-live="polite">
            {#each order as name, index (name)}
                {@const finishedAt = index < current ? doneAt[index] : undefined}
                {@const active = index === current}
                <li
                    class="flex items-center gap-3 rounded-md px-2 py-2 {active ? 'bg-hover' : ''}"
                    aria-current={active ? "step" : undefined}
                >
                    <span
                        class="grid size-6 shrink-0 place-items-center rounded-full border {index < current
                            ? 'border-transparent text-ink-3'
                            : active
                              ? 'border-ink text-ink'
                              : 'border-rule-strong text-ink-3'}"
                    >
                        {#if index < current}
                            <Check class="size-3.5" />
                        {:else if active}
                            <LoaderCircle class="size-3.5 animate-spin" />
                        {:else}
                            <span class="font-mono text-[10.5px]">{index + 1}</span>
                        {/if}
                    </span>
                    <span class="flex-1 text-[14px] {index > current ? 'text-ink-3' : 'text-ink'}">{t.pdf.stages[name]}</span>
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
