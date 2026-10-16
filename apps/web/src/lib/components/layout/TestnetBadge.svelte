<script lang="ts">
    /* BI に従い、札は作らず「#」を付けた文字を K55 で書く */
    import { i18n } from "#lib/i18n.svelte.js"
</script>

<span title={i18n.t.network.badgeTitle} class="font-mono text-[11px] text-ink-3">
    #testnet<span class="sr-only">{i18n.t.network.badgeTitle}</span>
</span>
