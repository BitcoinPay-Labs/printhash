<script lang="ts">
    /*
     * ウィザード上部のステップ表示。PC では 6 つを罫線でつないで並べ、スマホでは今のステップ名と進み具合だけを出す。
     * 書類を一枚ずつ整えていく流れが見えるように、済んだステップには墨の印を付ける。
     */
    import Check from "@lucide/svelte/icons/check"
    import { i18n } from "#lib/i18n.svelte.js"
    import { STEPS, type Step } from "#lib/new/draft.js"

    let {
        current,
        maxReachable,
        disabled = false,
        onjump,
    }: { current: number; maxReachable: number; disabled?: boolean; onjump: (step: number) => void } = $props()

    type StepKey = Step
    const stepKeys = STEPS

    const n = $derived(i18n.t.newContract)
    const total = stepKeys.length
    const currentKey = $derived(stepKeys[current - 1] as StepKey)
</script>

<nav aria-label={n.stepsLabel}>
    <!-- スマホ -->
    <div class="md:hidden">
        <div class="flex items-baseline justify-between gap-3">
            <p class="font-mono text-[11px] tracking-[0.12em] text-ink-3">{n.stepOf(current, total)}</p>
            <p class="text-[14px] font-semibold text-ink">{n.steps[currentKey]}</p>
        </div>
        <div class="mt-2 grid grid-cols-6 gap-1" aria-hidden="true">
            {#each stepKeys as key, index (key)}
                <span class="h-1 rounded-full {index + 1 < current ? 'bg-ink' : index + 1 === current ? 'bg-accent' : 'bg-rule'}"
                ></span>
            {/each}
        </div>
    </div>

    <!-- PC -->
    <ol class="hidden items-center md:flex">
        {#each stepKeys as key, index (key)}
            {@const step = index + 1}
            {@const isCurrent = step === current}
            {@const isDone = step < current}
            <li class="flex items-center {index < total - 1 ? 'flex-1' : ''}">
                <button
                    type="button"
                    onclick={() => onjump(step)}
                    disabled={disabled || step > maxReachable || step === stepKeys.length}
                    aria-current={isCurrent ? "step" : undefined}
                    class="group flex items-center gap-2.5 rounded-sm py-1 pr-2 text-left"
                >
                    <span
                        class="grid size-7 shrink-0 place-items-center rounded-full border font-mono text-[12px] font-semibold transition-colors {isCurrent
                            ? 'border-accent bg-accent text-accent-ink'
                            : isDone
                              ? 'border-ink bg-ink text-paper'
                              : 'border-rule-strong bg-surface text-ink-3 group-hover:border-ink-3'}"
                    >
                        {#if isDone}<Check class="size-3.5" />{:else}{step}{/if}
                    </span>
                    <span
                        data-label={n.steps[key]}
                        class="reserve-bold text-[13px] whitespace-nowrap {isCurrent
                            ? 'font-semibold text-ink'
                            : isDone
                              ? 'text-ink-2'
                              : 'text-ink-3'}">{n.steps[key]}</span
                    >
                </button>
                {#if index < total - 1}
                    <span
                        class="mx-2 h-px flex-1 {isDone ? 'bg-ink/60' : 'border-t border-dashed border-rule-strong'}"
                        aria-hidden="true"
                    ></span>
                {/if}
            </li>
        {/each}
    </ol>
</nav>
