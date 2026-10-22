<script lang="ts">
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
    import LogOut from "@lucide/svelte/icons/log-out"
    import Share2 from "@lucide/svelte/icons/share-2"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import { toTestnetWif } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { textActionClass } from "#lib/components/ui/styles.js"
    import { canShareText, downloadText, shareText } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { inviteLink } from "#lib/invite.js"
    import { session } from "#lib/session.svelte.js"
    import SecretBlock from "./SecretBlock.svelte"

    const p = $derived(i18n.t.keyPanel)
    let reveal = $state(false)
    let wif = $state<string | null>(null)

    /* 秘密鍵は見せるときだけ作り、閉じたら捨てる */
    $effect(() => {
        if (!session.keyPanelOpen || !session.key) {
            reveal = false
            wif = null
        }
    })

    function toggleReveal() {
        const key = session.key
        if (!key) return
        reveal = !reveal
        wif = reveal ? toTestnetWif(key.priv) : null
    }

    async function saveWif() {
        const key = session.key
        if (!key) return
        await downloadText(
            i18n.t.keyGate.backupFile(toTestnetWif(key.priv), key.pubHex, key.fpLong, new Date().toISOString()),
            `printhash-testnet-key-${key.fpLong.slice(0, 8)}.txt`,
        )
    }
</script>

{#if session.key}
    {@const key = session.key}
    {@const invite = inviteLink(window.location.origin, key.pubHex)}
    <Dialog open={session.keyPanelOpen} onclose={() => (session.keyPanelOpen = false)} title={p.title} placement="side">
        <div class="space-y-6">
            <!-- 指紋を大きく見せる。相手と口頭で照合しやすくするため -->
            <div class="rounded-lg bg-surface p-4">
                <div class="min-w-0">
                    <p class="text-[12px] text-ink-3">{p.fp}</p>
                    <p class="hash text-[20px] font-semibold tracking-wider">{key.fp}</p>
                </div>
            </div>

            <section class="space-y-2">
                <h3 class="text-[12.5px] font-medium text-ink-3">{p.addressLabel}</h3>
                <HashStrip value={key.pubHex} />
                <div class="flex flex-wrap gap-1">
                    <CopyButton value={key.pubHex} label={p.copyAddress} />
                    {#if canShareText()}
                        <button
                            type="button"
                            class={textActionClass}
                            onclick={() => shareText({ title: p.shareTitle, text: p.shareText(key.pubHex, key.fpLong) })}
                            ><Share2 class="size-3.5" />{p.share}</button
                        >
                    {/if}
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
                <p class="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink">
                    <ShieldAlert class="mt-[3px] size-3.5 shrink-0 text-danger" />{p.wifWarning}
                </p>
                {#if reveal && wif}
                    <SecretBlock label={i18n.t.keyGate.wifLabel}><HashStrip value={wif} class="text-[12px]" /></SecretBlock>
                {/if}
                <div class="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" onclick={toggleReveal}>
                        {#if reveal}<EyeOff class="size-3.5" />{p.hideWif}{:else}<Eye class="size-3.5" />{p.revealWif}{/if}
                    </Button>
                    <Button variant="secondary" size="sm" onclick={saveWif}><Download class="size-3.5" />{p.saveWif}</Button>
                </div>
            </section>

            <Button
                variant="ghost"
                class="w-full justify-start"
                disabled={session.logoutBlocked}
                title={session.logoutBlocked ? i18n.t.nav.logoutBlocked : undefined}
                onclick={() => session.logout()}
            >
                <LogOut class="size-4" />{i18n.t.nav.logout}
            </Button>
        </div>
    </Dialog>
{/if}
