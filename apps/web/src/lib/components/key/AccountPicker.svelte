<script lang="ts">
    import LogoMark from "#lib/components/brand/LogoMark.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import { cardClass, pageTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { ResolvedPasskeyAccount } from "#lib/vault.js"

    let {
        accounts,
        onselect,
        oncancel,
    }: {
        accounts: readonly ResolvedPasskeyAccount[]
        onselect: (account: ResolvedPasskeyAccount) => void
        oncancel: () => void
    } = $props()

    const p = $derived(i18n.t.passkey)

    function initialOf(a: ResolvedPasskeyAccount): string {
        const src = a.profile.name.trim() || a.profile.email.trim() || a.fp
        return src.slice(0, 1).toUpperCase()
    }

    function displayName(a: ResolvedPasskeyAccount): string {
        return a.profile.name.trim() || p.unnamedAccount
    }

    function secondaryText(a: ResolvedPasskeyAccount): string {
        return a.profile.email.trim() || a.fp
    }

    const sharedEmail = $derived.by(() => {
        const emails = new Set(accounts.map((a) => a.profile.email.trim()).filter(Boolean))
        return emails.size === 1 ? Array.from(emails)[0] : ""
    })
</script>

<section class="container-page py-14 sm:py-20" aria-labelledby="account-picker-title">
    <div class="{cardClass} mx-auto max-w-md space-y-6 p-6 sm:p-8">
        <div class="space-y-4">
            <LogoMark size={28} />
            <h1 id="account-picker-title" class={pageTitleClass}>{p.selectAccountTitle}</h1>
        </div>

        <div class="overflow-hidden rounded-xl border border-rule bg-paper divide-y divide-rule">
            {#each accounts as account (account.pubHex)}
                <button
                    type="button"
                    onclick={() => onselect(account)}
                    class="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                >
                    <span
                        class="grid size-8 shrink-0 place-items-center rounded-md bg-sunken text-[13px] font-semibold text-ink-2"
                        aria-hidden="true"
                    >
                        {initialOf(account)}
                    </span>
                    <span class="flex min-w-0 flex-1 items-baseline gap-2">
                        <span class="truncate text-[14px] font-semibold text-ink">{displayName(account)}</span>
                        <span class="truncate text-[12.5px] text-ink-3">{secondaryText(account)}</span>
                    </span>
                </button>
            {/each}
        </div>

        <div class="space-y-3 pt-2">
            <Button variant="secondary" size="lg" class="w-full" onclick={oncancel}>
                {p.tryDifferentAccount}
            </Button>

            <div class="flex items-center justify-between gap-2 text-[12.5px] text-ink-3">
                <span class="truncate">{sharedEmail || p.signedInPasskey}</span>
                <button
                    type="button"
                    onclick={oncancel}
                    class="shrink-0 font-medium text-ink-2 transition-colors hover:text-ink"
                >
                    {i18n.t.common.back}
                </button>
            </div>
        </div>
    </div>
</section>
