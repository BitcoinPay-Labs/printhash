<script lang="ts">
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
        import LogOut from "@lucide/svelte/icons/log-out"
    import Share2 from "@lucide/svelte/icons/share-2"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import Button from "#lib/components/ui/Button.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
        import { textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import SecretBlock from "./SecretBlock.svelte"

    const p = $derived(i18n.t.keyPanel)
    let reveal = $state(false)
</script>

{#if session.key}
    {@const key = session.key}
    {@const invite = `https://printhash.vercel.app/new?to=${key.pub}`}
    <Dialog open={session.keyPanelOpen} onclose={() => (session.keyPanelOpen = false)} title={p.title} placement="side">
        <div class="space-y-6">
            <!-- 指紋を角印の印影のように大きく見せる。相手と口頭で照合しやすくするため -->
            <div class="flex items-center gap-4 rounded-lg bg-surface p-4">
                <div class="grid size-16 shrink-0 place-items-center rounded-md border border-ink text-ink">
                    <span class="hash text-center text-[11px] leading-tight font-semibold">
                        {#each key.fp.split("·") as part (part)}<span class="block">{part}</span>{/each}
                    </span>
                </div>
                <div class="min-w-0">
                    <p class="text-[12px] text-ink-3">{p.fp}</p>
                    <p class="hash text-[20px] font-semibold tracking-wider">{key.fp}</p>
                </div>
            </div>

            <section class="space-y-2">
                <h3 class="text-[12.5px] font-medium text-ink-3">{p.addressLabel}</h3>
                <HashStrip value={key.pub} />
                <div class="flex flex-wrap gap-1">
                    <CopyButton value={key.pub} label={p.copyAddress} />
                    <button type="button" class={textActionClass}><Share2 class="size-3.5" />{p.share}</button>
                </div>
            </section>

            <section class="space-y-2">
                <h3 class="text-[12.5px] font-medium text-ink-3">{p.fpLong}</h3>
                <p class="hash text-[13px] text-ink-2">{key.fpLong}</p>
            </section>

            <section class="space-y-2">
                <h3 class="text-[12.5px] font-medium text-ink-3">{p.inviteLink}</h3>
                <p class="hash truncate rounded-sm bg-sunken px-2 py-1.5 text-[12px] text-ink-2">{invite}</p>
                <CopyButton value={invite} label={p.copyInvite} />
            </section>

            <section class="dash-rule space-y-3 border-t pt-5">
                <h3 class="text-[13px] font-semibold">{p.backupTitle}</h3>
                <p class="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink"><ShieldAlert class="mt-[3px] size-3.5 shrink-0 text-danger" />{p.wifWarning}</p>
                {#if reveal}
                    <SecretBlock label="testnet WIF"><HashStrip value={key.wif} class="text-[12px]" /></SecretBlock>
                {/if}
                <div class="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" onclick={() => (reveal = !reveal)}>
                        {#if reveal}<EyeOff class="size-3.5" />{p.hideWif}{:else}<Eye class="size-3.5" />{p.revealWif}{/if}
                    </Button>
                    <Button variant="secondary" size="sm"><Download class="size-3.5" />{p.saveWif}</Button>
                </div>
            </section>

            <Button variant="ghost" class="w-full justify-start" onclick={() => session.logout()}>
                <LogOut class="size-4" />{i18n.t.nav.logout}
            </Button>
        </div>
    </Dialog>
{/if}
