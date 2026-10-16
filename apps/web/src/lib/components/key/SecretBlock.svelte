<script lang="ts">
    /* 秘密の値を入れる枠。朱の破線で囲み、扱いに注意が要ることを示す */
    import type { Snippet } from "svelte"

    let { label, children }: { label: string; children: Snippet } = $props()
</script>

<div class="rounded-md border border-dashed border-ink p-3">
    <p class="mb-1.5 font-mono text-[10.5px] text-ink-3">{label}</p>
    {@render children()}
</div>
