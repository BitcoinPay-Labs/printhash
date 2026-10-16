<script lang="ts">
    /* 鍵が要るページを包む。ログインしていなければ、空のページの上に鍵ゲートを出す */
    import type { Snippet } from "svelte"
    import { session } from "#lib/session.svelte.js"
    import KeyGate from "./KeyGate.svelte"

    let { contractNote = false, children }: { contractNote?: boolean; children: Snippet } = $props()
</script>

{#if session.ready}
    {#if session.key}
        {@render children()}
    {:else}
        <KeyGate {contractNote} />
    {/if}
{/if}
