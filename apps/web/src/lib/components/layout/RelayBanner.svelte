<script lang="ts">
    /* リレーにつながらないあいだと、ネットワークが食い違うあいだだけ、ヘッダーの下に 1 行出す */
    import CloudOff from "@lucide/svelte/icons/cloud-off"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { NETWORK } from "#lib/config.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { relay } from "#lib/relay.svelte.js"

    const state = $derived(relay.state)
</script>

{#if state.reachability === "unreachable" || state.wocFallback || relay.mismatch}
    <div class="border-b border-dashed border-rule-strong bg-paper" role="status">
        <p class="container-header flex items-start gap-2 py-2 text-[12.5px] text-ink">
            {#if relay.mismatch}
                <TriangleAlert class="mt-[3px] size-3.5 shrink-0 text-danger" />
                {i18n.t.network.mismatch(state.health?.network ?? "", NETWORK)}
            {:else}
                <CloudOff class="mt-[3px] size-3.5 shrink-0 text-warn" />
                {state.wocFallback ? i18n.t.relay.wocFallback : i18n.t.relay.unreachable}
            {/if}
        </p>
    </div>
{/if}
