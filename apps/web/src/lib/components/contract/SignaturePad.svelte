<script lang="ts">
    /*
     * 署名パッドの見た目だけのモック。押すたびに 1 画ずつ増え、署名か印影のそれらしい形を描く。
     * 本物は指やペンの軌跡を記録する。
     */
    import Eraser from "@lucide/svelte/icons/eraser"
    import Undo2 from "@lucide/svelte/icons/undo-2"
    import SignatureInk from "#lib/components/doc/SignatureInk.svelte"
    import { textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let {
        kind,
        label,
        strokes = $bindable(0),
        disabled = false,
    }: { kind: "signature" | "stamp"; label: string; strokes?: number; disabled?: boolean } = $props()

    const p = $derived(i18n.t.signaturePad)
</script>

<div class="space-y-1.5">
    <div class="flex items-baseline justify-between gap-2">
        <span class="text-[13px] font-medium text-ink">{label}</span>
        <span class="font-mono text-[11.5px] text-ink-3">{p.strokes(strokes)}</span>
    </div>
    <button
        type="button"
        aria-label={p.label}
        aria-roledescription={p.roleDescription}
        {disabled}
        onclick={() => (strokes += 1)}
        class="relative grid w-full place-items-center overflow-hidden rounded-md border border-dashed border-rule-strong bg-sunken/60 text-ink transition-colors hover:border-ink-3 disabled:opacity-50 {kind ===
        'stamp'
            ? 'h-28'
            : 'h-32'}"
    >
        {#if strokes === 0}
            <span class="px-4 text-[12.5px] text-ink-3">{kind === "stamp" ? p.stampHint : p.hint}</span>
        {:else if kind === "stamp"}
            <span
                class="grid size-20 place-items-center rounded-full border-[3px] border-shu font-display text-[18px] font-bold text-shu"
                style:opacity={Math.min(1, 0.35 + strokes * 0.2)}>山田</span
            >
        {:else}
            <SignatureInk class="h-20 w-auto text-ink" />
        {/if}
        {#if kind === "signature"}
            <!-- 署名の基準線 -->
            <span class="pointer-events-none absolute inset-x-6 bottom-6 h-px bg-rule-strong" aria-hidden="true"></span>
        {/if}
    </button>
    <div class="flex justify-end gap-1">
        <button type="button" class={textActionClass} disabled={strokes === 0 || disabled} onclick={() => (strokes -= 1)}>
            <Undo2 class="size-3.5" />{p.undo}
        </button>
        <button type="button" class={textActionClass} disabled={strokes === 0 || disabled} onclick={() => (strokes = 0)}>
            <Eraser class="size-3.5" />{p.clear}
        </button>
    </div>
</div>
