<script lang="ts">
    /*
     * beautifului の Thinking にならった段階の一覧。済んだ段にチェック、今の段に点滅、失敗した段に印を付ける。
     * 見出しを押すと畳める
     */
    import Check from "@lucide/svelte/icons/check"
    import ChevronDown from "@lucide/svelte/icons/chevron-down"
    import Sparkle from "@lucide/svelte/icons/sparkle"
    import X from "@lucide/svelte/icons/x"

    export type Step = { label: string; state: "done" | "active" | "pending" | "failed"; meta?: string }

    let { title, steps, open = $bindable(true) }: { title: string; steps: Step[]; open?: boolean } = $props()
</script>

<div class="text-[13px]">
    <button
        type="button"
        onclick={() => (open = !open)}
        aria-expanded={open}
        class="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 text-ink-2 transition-colors hover:bg-hover hover:text-ink"
    >
        <Sparkle class="size-3.5" />
        <span class="font-medium">{title}</span>
        <ChevronDown class="size-3.5 transition-transform {open ? 'rotate-180' : ''}" />
    </button>
    {#if open}
        <ol class="relative mt-2 ml-[7px] space-y-2.5 border-l border-rule-strong pl-5">
            {#each steps as step (step.label)}
                <li class="flex items-center gap-2.5">
                    <span class="-ml-[29px] grid size-4 place-items-center bg-paper">
                        {#if step.state === "done"}
                            <Check class="size-3.5 text-ink-3" />
                        {:else if step.state === "failed"}
                            <X class="size-3.5 text-danger" />
                        {:else if step.state === "active"}
                            <span class="size-1.5 animate-pulse rounded-full bg-ink"></span>
                        {:else}
                            <span class="size-1.5 rounded-full border border-rule-strong"></span>
                        {/if}
                    </span>
                    <span class={step.state === "pending" ? "text-ink-3" : "text-ink"}>{step.label}</span>
                    {#if step.meta}<span class="font-mono text-[11.5px] text-ink-3">{step.meta}</span>{/if}
                </li>
            {/each}
        </ol>
    {/if}
</div>
