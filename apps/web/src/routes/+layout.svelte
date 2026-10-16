<script lang="ts">
    import "./layout.css"
    import { onMount } from "svelte"
    import KeyPanel from "#lib/components/key/KeyPanel.svelte"
    import Footer from "#lib/components/layout/Footer.svelte"
    import Header from "#lib/components/layout/Header.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import { theme } from "#lib/theme.svelte.js"
    import type { LayoutProps } from "./$types"

    let { children }: LayoutProps = $props()

    onMount(() => {
        i18n.restore()
        theme.restore()
        session.restore()
    })

    $effect(() => {
        document.documentElement.lang = i18n.locale
    })
</script>

<svelte:head>
    <title>PrintHash — on-chain e-contracts (BSV testnet, experimental)</title>
    <meta name="description" content="On-chain e-contracts, encrypted in your browser. An experiment on the BSV testnet." />
</svelte:head>

<div class="flex min-h-dvh flex-col">
    <Header />
    <main class="flex-1">{@render children()}</main>
    <Footer />
</div>
<KeyPanel />
