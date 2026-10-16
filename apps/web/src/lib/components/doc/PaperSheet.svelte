<script lang="ts">
    /*
     * 契約書の 1 ページのモック。A4 の比率で、文字の代わりに本文らしい行を描く。
     * 本物では PDF から変換したオンチェーン版をここに描画する。
     * ダークモードでも紙は白いまま見せる。署名対象の見た目を変えないため。
     */
    import type { Snippet } from "svelte"
    import type { SheetField } from "#lib/mock/data.js"
    import SheetFieldView from "./SheetField.svelte"

    let {
        page = 1,
        title,
        fields = [],
        selectedId,
        watermark,
        variant = "onchain",
        onplace,
        onselect,
        field: fieldSnippet,
        class: className = "",
    }: {
        page?: number
        title?: string
        fields?: SheetField[]
        selectedId?: string | null
        watermark?: string
        /* onchain は変換後の版、original は元の PDF。元の PDF にはロゴと画像がある */
        variant?: "onchain" | "original"
        onplace?: (point: { x: number; y: number }) => void
        onselect?: (field: SheetField) => void
        field?: Snippet<[SheetField]>
        class?: string
    } = $props()

    const lines: { w: number; gap?: boolean; heading?: boolean }[] = [
        { w: 0, gap: true },
        { w: 0.92 },
        { w: 0.88 },
        { w: 0.95 },
        { w: 0.6 },
        { w: 0, gap: true },
        { w: 0.3, heading: true },
        { w: 0.94 },
        { w: 0.9 },
        { w: 0.72 },
        { w: 0, gap: true },
        { w: 0.3, heading: true },
        { w: 0.91 },
        { w: 0.95 },
        { w: 0.86 },
        { w: 0.93 },
        { w: 0.4 },
        { w: 0, gap: true },
        { w: 0.3, heading: true },
        { w: 0.89 },
        { w: 0.66 },
    ]
    const pageFields = $derived(fields.filter((f) => f.page === page))

    function place(event: MouseEvent) {
        if (!onplace || event.target !== event.currentTarget) return
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
        onplace({ x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height })
    }
</script>

<!-- 欄の配置はキーボードでも「中央に追加」ボタンから行える -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
    class="paper-sheet relative aspect-[595/842] w-full overflow-hidden rounded-[3px] bg-sheet text-sheet-ink shadow-paper [container-type:inline-size] {onplace
        ? 'cursor-crosshair'
        : ''} {className}"
    onclick={place}
>
    <div class="pointer-events-none absolute inset-[9%_10%] flex flex-col gap-[1.6%]">
        {#if variant === "original"}
            <div class="mb-[2%] flex items-center justify-between">
                <div class="h-[6cqw] w-[18cqw] rounded-[2px] bg-gradient-to-br from-[#555] to-[#bbb]"></div>
                <div class="grid size-[9cqw] place-items-center rounded-full border-[0.5cqw] border-[#555]/70">
                    <span class="text-[2.4cqw] font-bold text-[#555]/70">社印</span>
                </div>
            </div>
        {/if}
        {#if page === 1 && title}
            <p class="text-center text-[3.2cqw] font-semibold tracking-[0.3em]">{title}</p>
        {/if}
        {#each lines as line, index (index)}
            <div
                class="rounded-[1px] {line.gap ? 'h-[1.2%]' : line.heading ? 'h-[1.1%] bg-sheet-ink/70' : 'h-[0.9%] bg-sheet-ink/25'}"
                style:width="{line.w * 100}%"
            ></div>
        {/each}
        {#if page > 1}
            <div class="mt-[4%] grid grid-cols-2 gap-[6%]">
                <div class="h-px bg-sheet-rule"></div>
                <div class="h-px bg-sheet-rule"></div>
            </div>
        {/if}
    </div>

    {#each pageFields as f (f.id)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <div
            class="absolute {onselect ? 'cursor-pointer' : ''}"
            style:left="{f.x * 100}%"
            style:top="{f.y * 100}%"
            style:width="{f.w * 100}%"
            style:height="{f.h * 100}%"
            onclick={() => onselect?.(f)}
        >
            {#if fieldSnippet}{@render fieldSnippet(f)}{:else}<SheetFieldView field={f} selected={selectedId === f.id} />{/if}
        </div>
    {/each}

    {#if watermark}
        <div class="pointer-events-none absolute inset-0 grid place-items-center">
            <span
                class="-rotate-[24deg] rounded-[4px] border-[0.6cqw] border-[#c62828]/60 px-[3cqw] py-[0.6cqw] text-[7cqw] font-bold tracking-[0.2em] text-[#c62828]/60"
                >{watermark}</span
            >
        </div>
    {/if}

    <span class="absolute right-[4%] bottom-[2.5%] font-mono text-[1.6cqw] text-sheet-ink/40">{page}</span>
</div>
