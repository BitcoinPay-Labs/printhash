<script lang="ts">
    /* 紙の上の欄。自分の欄は朱、相手の欄は藍の破線で囲む。紙は常に白なので色は固定値にする */
    import type { SheetField } from "#lib/mock/data.js"
    import SignatureInk from "./SignatureInk.svelte"

    let { field, selected = false, highlight = false }: { field: SheetField; selected?: boolean; highlight?: boolean } =
        $props()
    const mine = $derived(field.assignee === "issuer")
</script>

<div
    class="flex size-full items-end rounded-[2px] border p-[3%] {mine
        ? 'border-[#000000] bg-[#000000]/8'
        : 'border-[#777777] bg-[#777777]/8'} {field.filled ? 'border-transparent bg-transparent' : 'border-dashed'} {selected
        ? 'ring-2 ring-[#000000] ring-offset-1'
        : ''} {highlight ? 'animate-pulse' : ''}"
>
    {#if field.filled && field.kind === "signature"}
        <SignatureInk class="text-[#000000]" />
    {:else if field.filled && field.kind === "stamp"}
        <span
            class="mx-auto grid aspect-square h-[95%] place-items-center rounded-full border-2 border-[#000000] text-[10px] font-bold text-[#000000]"
            >山田</span
        >
    {:else if field.filled && field.value}
        <span class="text-[clamp(7px,1.6cqw,12px)] leading-none text-[#000000]">{field.value}</span>
    {:else}
        <span class="truncate text-[clamp(7px,1.3cqw,10px)] font-medium {mine ? 'text-[#000000]' : 'text-[#777777]'}"
            >{field.label}{field.required ? " *" : ""}</span
        >
    {/if}
</div>
