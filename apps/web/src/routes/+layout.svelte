<script lang="ts">
    import "./layout.css"
    import { onMount } from "svelte"
    import KeyPanel from "#lib/components/key/KeyPanel.svelte"
    import Footer from "#lib/components/layout/Footer.svelte"
    import Header from "#lib/components/layout/Header.svelte"
    import RelayBanner from "#lib/components/layout/RelayBanner.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { relay } from "#lib/relay.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import type { LayoutProps } from "./$types"

    let { children }: LayoutProps = $props()

    onMount(() => {
        i18n.restore()
        const stopSync = session.start()
        const stopRelay = relay.start()
        return () => {
            stopSync()
            stopRelay()
        }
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
    <RelayBanner />
    <main class="flex-1">{@render children()}</main>
    <Footer />
</div>
<KeyPanel />
