<script lang="ts">
    import PublicKeyChip from "./PublicKeyChip.svelte"
    import Menu from "@lucide/svelte/icons/menu"
    import X from "@lucide/svelte/icons/x"
    import { page } from "$app/state"
    import Logo from "#lib/components/brand/Logo.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import LocaleToggle from "./LocaleToggle.svelte"
    import TestnetBadge from "./TestnetBadge.svelte"

    let menuOpen = $state(false)
    const nav = $derived([
        { href: "/new", label: i18n.t.nav.newContract },
        { href: "/dashboard", label: i18n.t.nav.dashboard },
        { href: "/contacts", label: i18n.t.nav.contacts },
    ])
</script>

<header class="sticky top-0 z-30 bg-paper/80 backdrop-blur-md">
    <div class="container-header flex h-16 items-center gap-3 sm:gap-4">
        <a href="/" aria-label={i18n.t.nav.home} class="flex items-center"><Logo size={21} /></a>
        <TestnetBadge />

        <nav aria-label={i18n.t.nav.menu} class="ml-4 hidden items-center gap-0.5 md:flex">
            {#each nav as item (item.href)}
                {@const active = page.url.pathname === item.href}
                <a
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    class="rounded-full px-3 py-1 text-[13px] font-medium transition-colors {active
                        ? 'bg-hover text-ink'
                        : 'text-ink-3 hover:text-ink'}"
                >
                    {item.label}
                </a>
            {/each}
        </nav>

        <div class="ml-auto flex items-center gap-1.5">
            {#if session.key}
                <button
                    type="button"
                    onclick={() => (session.keyPanelOpen = true)}
                    aria-label={i18n.t.nav.keyChip(session.profile.name || session.key.fp)}
                    class="hidden h-9 items-center gap-2 rounded-full bg-raised px-3 text-[13px] font-medium text-ink shadow-1 transition-colors hover:bg-hover sm:inline-flex"
                >
                    <span class="grid size-5 place-items-center rounded-full bg-sunken text-[11px] font-semibold text-ink-2">
                        {(session.profile.name || session.profile.email || session.key.fp).slice(0, 1).toUpperCase()}
                    </span>
                    <span class="max-w-28 truncate">{session.profile.name || session.key.fp}</span>
                </button>
                <PublicKeyChip value={session.key.pubHex} class="hidden sm:inline-flex" />
            {/if}
            <LocaleToggle class="hidden sm:inline-flex" />
            <button
                type="button"
                aria-label={i18n.t.nav.menu}
                aria-expanded={menuOpen}
                onclick={() => (menuOpen = !menuOpen)}
                class="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-hover"
            >
                {#if menuOpen}<X class="size-5" />{:else}<Menu class="size-5" />{/if}
            </button>
        </div>
    </div>

    {#if menuOpen}
        <div class="border-t border-dashed border-rule-strong bg-paper pt-2 pb-4"><div class="container-header">
            <nav aria-label={i18n.t.nav.menu} class="flex flex-col">
                {#each nav as item (item.href)}
                    <a href={item.href} onclick={() => (menuOpen = false)} class="border-b border-dashed border-rule-strong py-3 text-[15px] font-medium"
                        >{item.label}</a
                    >
                {/each}
            </nav>
            {#if session.key}
                <div class="mt-4 sm:hidden"><PublicKeyChip value={session.key.pubHex} /></div>
            {/if}
            <div class="mt-4 flex items-center justify-between gap-3">
                {#if session.key}
                    <button
                        type="button"
                        onclick={() => {
                            menuOpen = false
                            session.keyPanelOpen = true
                        }}
                        class="inline-flex h-9 items-center gap-2 rounded-full bg-raised px-3 text-[13px] shadow-1"
                    >
                        {i18n.t.keyPanel.title}
                    </button>
                {:else}
                    <span></span>
                {/if}
                <LocaleToggle />
            </div>
        </div>
        </div>
    {/if}
</header>
