<script lang="ts">
    /*
     * 締結した契約の状態カードに押す朱の丸印。押した瞬間の沈み込みを短い動きで見せる。
     * 飾りなので読み上げからは外し、締結の事実は状態バッジが伝える。
     */
    let { label, date, class: className = "" }: { label: string; date: string; class?: string } = $props()
</script>

<div
    class="seal pointer-events-none grid size-[88px] rotate-[-12deg] place-items-center rounded-full border-[3px] border-shu text-shu {className}"
    aria-hidden="true"
>
    <div class="grid size-[74px] place-items-center rounded-full border border-shu/70 px-1 text-center">
        <span class="font-display text-[17px] leading-none font-extrabold tracking-[0.12em]">{label}</span>
        <span class="-mt-3 font-mono text-[8.5px] leading-none tracking-[0.08em]">{date}</span>
    </div>
</div>

<style>
    .seal {
        opacity: 0.88;
        animation: press 520ms cubic-bezier(0.2, 0.9, 0.3, 1.2) both;
    }

    @keyframes press {
        0% {
            opacity: 0;
            transform: rotate(-12deg) scale(1.5);
        }
        60% {
            opacity: 0.95;
            transform: rotate(-12deg) scale(0.94);
        }
        100% {
            opacity: 0.88;
            transform: rotate(-12deg) scale(1);
        }
    }
</style>
