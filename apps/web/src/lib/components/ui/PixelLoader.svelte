<script lang="ts">
    /*
     * beautifului の Loading State にならった待ち表示。3 x 3 の点が順に明滅し、経過秒を添える。
     * 文言は動詞 1 語にし、何をしているかの説明は書かない
     */
    import { onMount } from "svelte"

    let { label, startedAt, class: className = "" }: { label: string; startedAt?: number; class?: string } = $props()

    let mountedAt = $state(0)
    let now = $state(0)
    onMount(() => {
        mountedAt = Date.now()
        now = mountedAt
        const timer = setInterval(() => (now = Date.now()), 100)
        return () => clearInterval(timer)
    })
    const elapsed = $derived((Math.max(0, now - (startedAt ?? mountedAt)) / 1000).toFixed(1))
    /* 点が光る順番。中心から外へ渦を巻く */
    const order = [4, 5, 8, 7, 6, 3, 0, 1, 2]
</script>

<div class="inline-flex items-center gap-2.5 {className}" role="status" aria-live="polite">
    <span class="grid grid-cols-3 gap-[2px]" aria-hidden="true">
        {#each Array.from({ length: 9 }) as _, index (index)}
            <span
                class="pixel size-[4px] rounded-[1px] bg-ink"
                style:animation-delay="{order.indexOf(index) * 90}ms"
            ></span>
        {/each}
    </span>
    <span class="shimmer text-[13px] font-medium">{label}</span>
    <span class="font-mono text-[12px] text-ink-3 tabular-nums">{elapsed}s</span>
</div>

<style>
    .pixel {
        animation: pixel 0.9s ease-in-out infinite;
        opacity: 0.18;
    }
    @keyframes pixel {
        0%,
        100% {
            opacity: 0.18;
        }
        40% {
            opacity: 1;
        }
    }
    .shimmer {
        background: linear-gradient(90deg, var(--ink-3) 0%, var(--ink) 50%, var(--ink-3) 100%);
        background-size: 200% 100%;
        background-clip: text;
        color: transparent;
        animation: shimmer 1.6s linear infinite;
    }
    @keyframes shimmer {
        from {
            background-position: 100% 0;
        }
        to {
            background-position: -100% 0;
        }
    }
</style>
