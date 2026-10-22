<script lang="ts">
    /* 紙の上の欄。自分の欄は K100、相手の欄は K55 の破線で囲む。紙は常に白なので色は固定値にする */
    import type { SheetFieldData } from "./sheet.js"
    import SignatureInk from "./SignatureInk.svelte"

    let {
        field,
        selected = false,
        highlight = false,
    }: { field: SheetFieldData; selected?: boolean; highlight?: boolean } = $props()
    const mine = $derived(field.assignee === "issuer")
    const drawn = $derived(field.kind === "signature" || field.kind === "stamp")
</script>

<div
    class="flex size-full items-end rounded-[2px] border p-[3%] {mine
        ? 'border-[#000000] bg-[#000000]/8'
        : 'border-[#777777] bg-[#777777]/8'} {field.filled ? 'border-transparent bg-transparent' : 'border-dashed'} {selected
        ? 'ring-1 ring-[#000000] ring-offset-1'
        : ''} {highlight ? 'animate-pulse' : ''}"
>
    {#if field.filled && drawn && field.strokes && field.w_q && field.h_q}
        <svg
            viewBox="0 0 {field.w_q} {field.h_q}"
            class="absolute inset-0 size-full"
            preserveAspectRatio="none"
            aria-hidden="true"
        >
            {#each field.strokes as stroke, index (index)}
                <polyline
                    points={stroke.map(([x, y]) => `${x},${(field.h_q ?? 0) - y}`).join(" ")}
                    fill="none"
                    stroke={field.kind === "stamp" ? "#D7261E" : "#000000"}
                    stroke-width="12"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                />
            {/each}
        </svg>
    {:else if field.filled && drawn}
        <SignatureInk class="text-[#000000]" />
    {:else if field.filled && field.value}
        <span class="truncate text-[clamp(7px,1.6cqw,12px)] leading-none text-[#000000]">{field.value}</span>
    {:else}
        <span class="truncate text-[clamp(7px,1.3cqw,10px)] font-medium {mine ? 'text-[#000000]' : 'text-[#777777]'}"
            >{field.label}{field.required ? " *" : ""}</span
        >
    {/if}
</div>
