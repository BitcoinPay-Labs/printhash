<script lang="ts">
    import KeyRound from "@lucide/svelte/icons/key-round"
    import Menu from "@lucide/svelte/icons/menu"
    import X from "@lucide/svelte/icons/x"
    import { page } from "$app/state"
    import Logo from "#lib/components/brand/Logo.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import LocaleToggle from "./LocaleToggle.svelte"
    import TestnetBadge from "./TestnetBadge.svelte"
    import ThemeToggle from "./ThemeToggle.svelte"

    let menuOpen = $state(false)
    const nav = $derived([
        { href: "/new", label: i18n.t.nav.newContract },
        { href: "/dashboard", label: i18n.t.nav.dashboard },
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
                    aria-label={i18n.t.nav.keyChip(session.key.fp)}
                    class="hidden h-8 items-center gap-2 rounded-full bg-raised pr-3 pl-2.5 text-[12px] text-ink-2 shadow-1 transition-colors hover:text-ink sm:inline-flex"
                >
                    <KeyRound class="size-3.5" />
                    <span class="hash">{session.key.fp}</span>
                </button>
            {/if}
            <ThemeToggle />
            <LocaleToggle class="hidden sm:inline-flex" />
            <button
                type="button"
                aria-label={i18n.t.nav.menu}
                aria-expanded={menuOpen}
                onclick={() => (menuOpen = !menuOpen)}
                class="grid size-9 place-items-center rounded-full text-ink-2 hover:bg-hover md:hidden"
            >
                {#if menuOpen}<X class="size-5" />{:else}<Menu class="size-5" />{/if}
            </button>
        </div>
    </div>

    {#if menuOpen}
        <div class="border-t border-dashed border-rule-strong bg-paper pt-2 pb-4 md:hidden"><div class="container-header">
            <nav aria-label={i18n.t.nav.menu} class="flex flex-col">
                {#each nav as item (item.href)}
                    <a href={item.href} onclick={() => (menuOpen = false)} class="border-b border-dashed border-rule-strong py-3 text-[15px] font-medium"
                        >{item.label}</a
                    >
                {/each}
            </nav>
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
                        <KeyRound class="size-3.5" />
                        <span class="hash">{session.key.fp}</span>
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
