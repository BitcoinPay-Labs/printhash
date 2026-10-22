<script lang="ts">
    /* BI に従い、札は作らず「#」を付けた文字を K55 で書く。モックのビルドかリレーなら #mock */
    import { i18n } from "#lib/i18n.svelte.js"
    import { relay } from "#lib/relay.svelte.js"

    const mock = $derived(relay.badge === "MOCK")
    const title = $derived(mock ? i18n.t.network.mockBadgeTitle : i18n.t.network.badgeTitle)
</script>

<span {title} class="font-mono text-[11px] text-ink-3">
    {mock ? "#mock" : "#testnet"}<span class="sr-only">{title}</span>
</span>
