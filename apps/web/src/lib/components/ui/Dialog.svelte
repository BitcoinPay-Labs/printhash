<script lang="ts">
    /*
     * ネイティブの dialog を使うモーダル。フォーカスの閉じ込めと Esc での閉じ方はブラウザに任せる。
     * placement が "side" のときは右から出るパネルになる。
     */
    import X from "@lucide/svelte/icons/x"
    import type { Snippet } from "svelte"
    import { i18n } from "#lib/i18n.svelte.js"

    let {
        open,
        onclose,
        title,
        dismissible = true,
        placement = "center",
        width = "md",
        headerExtra,
        children,
    }: {
        open: boolean
        onclose?: () => void
        title: string
        dismissible?: boolean
        placement?: "center" | "side"
        width?: "sm" | "md" | "lg"
        headerExtra?: Snippet
        children: Snippet
    } = $props()

    let dialog = $state<HTMLDialogElement>()

    $effect(() => {
        if (!dialog) return
        if (open && !dialog.open) dialog.showModal()
        if (!open && dialog.open) dialog.close()
    })

    const widths = { sm: "sm:max-w-[400px]", md: "sm:max-w-[480px]", lg: "sm:max-w-[640px]" }
    const frame = $derived(
        placement === "side"
            ? "ml-auto mr-0 h-dvh max-h-dvh w-full max-w-[440px] rounded-none border-l"
            : `m-auto w-[calc(100%-24px)] ${widths[width]} rounded-lg border`,
    )
</script>

<dialog
    bind:this={dialog}
    oncancel={(event) => {
        if (!dismissible) event.preventDefault()
        else onclose?.()
    }}
    onclick={(event) => {
        if (dismissible && event.target === dialog) onclose?.()
    }}
    class="{frame} border-transparent bg-raised p-0 text-ink shadow-2 backdrop:bg-[var(--scrim)] backdrop:backdrop-blur-[3px]"
>
    <div class="flex max-h-[inherit] flex-col">
        <header class="flex items-center justify-between gap-4 px-5 pt-5 pb-1">
            <h2 class="text-[15px] leading-snug font-semibold tracking-[-0.01em]">{title}</h2>
            <div class="flex shrink-0 items-center gap-1">
                {@render headerExtra?.()}
                {#if dismissible && onclose}
                    <button
                        type="button"
                        onclick={onclose}
                        aria-label={i18n.t.common.close}
                        class="grid size-7 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
                    >
                        <X class="size-4" />
                    </button>
                {/if}
            </div>
        </header>
        <div class="overflow-y-auto px-5 pt-2 pb-5">{@render children()}</div>
    </div>
</dialog>
