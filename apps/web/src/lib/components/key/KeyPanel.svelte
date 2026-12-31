<script lang="ts">
    import Check from "@lucide/svelte/icons/check"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import Link2 from "@lucide/svelte/icons/link-2"
    import LogOut from "@lucide/svelte/icons/log-out"
    import Plus from "@lucide/svelte/icons/plus"
    import Share2 from "@lucide/svelte/icons/share-2"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import Trash2 from "@lucide/svelte/icons/trash-2"
    import { toTestnetWif } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { inputClass, textActionClass } from "#lib/components/ui/styles.js"
    import { canShareText, downloadText, shareText } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { inviteLink } from "#lib/invite.js"
    import {
        buildMcpClientConfigJson,
        type IssuedMcpApiKey,
        issueMcpApiKey,
        listMcpApiKeys,
        type McpApiKeyScope,
        type McpApiKeySummary,
        revokeMcpApiKey,
    } from "#lib/mcp-keys.js"
    import {
        type PasskeyErrorCode,
        passkeyAuthenticate,
        passkeyCreateCredential,
        passkeySupported,
        toPasskeyError,
    } from "#lib/passkey.js"
    import { session } from "#lib/session.svelte.js"
    import { defaultPasskeyLabel, linkPasskeyToAccount } from "#lib/vault.js"
    import SecretBlock from "./SecretBlock.svelte"

    const errorKey = {
        unsupported: "unsupported",
        "prf-unsupported": "prfUnsupported",
        cancelled: "cancelled",
        failed: "failed",
    } as const satisfies Record<PasskeyErrorCode, string>

    const p = $derived(i18n.t.keyPanel)
    const pk = $derived(i18n.t.passkey)
    let reveal = $state(false)
    let wif = $state<string | null>(null)

    let nameInput = $state("")
    let emailInput = $state("")
    let savingProfile = $state(false)
    let profileSaved = $state(false)

    let passkeyLabel = $state("")
    let addingPasskey = $state(false)
    let passkeyError = $state<PasskeyErrorCode | null>(null)
    let passkeyAdded = $state(false)

    let mcpKeys = $state<McpApiKeySummary[]>([])
    let mcpLabel = $state("")
    let mcpScope = $state<McpApiKeyScope>("draft")
    let mcpBusy = $state(false)
    let mcpError = $state(false)
    let newlyIssuedKey = $state<IssuedMcpApiKey | null>(null)

    /* 秘密鍵は見せるときだけ作り、閉じたら捨てる。開いたときにプロフィール入力と MCP キーを同期する */
    $effect(() => {
        if (!session.keyPanelOpen || !session.key) {
            reveal = false
            wif = null
            profileSaved = false
            passkeyError = null
            passkeyAdded = false
            newlyIssuedKey = null
            mcpError = false
        } else {
            nameInput = session.profile.name
            emailInput = session.profile.email
            const pubHex = session.key.pubHex
            void listMcpApiKeys(pubHex)
                .then((keys) => {
                    mcpKeys = keys
                })
                .catch(() => {
                    mcpKeys = []
                })
        }
    })

    async function createMcpKey() {
        const key = session.key
        if (!key || mcpBusy) return
        mcpBusy = true
        mcpError = false
        newlyIssuedKey = null
        try {
            const issued = await issueMcpApiKey({
                pubHex: key.pubHex,
                label: mcpLabel.trim() || "MCP",
                scope: mcpScope,
                ...(mcpScope === "full" ? { agentWif: toTestnetWif(key.priv) } : {}),
            })
            newlyIssuedKey = issued
            mcpLabel = ""
            mcpKeys = [
                {
                    keyHash: issued.keyHash,
                    keyPrefix: issued.keyPrefix,
                    label: issued.label,
                    scope: issued.scope,
                    createdAt: issued.createdAt,
                    lastUsedAt: null,
                },
                ...mcpKeys,
            ]
        } catch {
            mcpError = true
        } finally {
            mcpBusy = false
        }
    }

    async function removeMcpKey(keyHash: string) {
        const key = session.key
        if (!key || mcpBusy) return
        mcpBusy = true
        mcpError = false
        try {
            await revokeMcpApiKey(keyHash, key.pubHex)
            mcpKeys = mcpKeys.filter((k) => k.keyHash !== keyHash)
            if (newlyIssuedKey?.keyHash === keyHash) newlyIssuedKey = null
        } catch {
            mcpError = true
        } finally {
            mcpBusy = false
        }
    }

    async function saveProfile(event: SubmitEvent) {
        event.preventDefault()
        savingProfile = true
        profileSaved = false
        try {
            const ok = await session.saveProfile({ name: nameInput, email: emailInput })
            profileSaved = ok
        } finally {
            savingProfile = false
        }
    }

    async function addNewPasskey() {
        const key = session.key
        if (!key) return
        passkeyError = null
        passkeyAdded = false
        addingPasskey = true
        try {
            const label = passkeyLabel.trim() || defaultPasskeyLabel()
            const credName = session.profile.name.trim() || session.profile.email.trim() || `PrintHash ${key.fp}`
            const auth = await passkeyCreateCredential(credName)
            await linkPasskeyToAccount(key, auth, label)
            await session.refreshVault()
            passkeyLabel = ""
            passkeyAdded = true
        } catch (e) {
            passkeyError = toPasskeyError(e).code
        } finally {
            addingPasskey = false
        }
    }

    async function linkExistingPasskey() {
        const key = session.key
        if (!key) return
        passkeyError = null
        passkeyAdded = false
        addingPasskey = true
        try {
            const label = passkeyLabel.trim() || defaultPasskeyLabel()
            const auth = await passkeyAuthenticate()
            await linkPasskeyToAccount(key, auth, label, { preserveLegacy: true })
            await session.refreshVault()
            passkeyLabel = ""
            passkeyAdded = true
        } catch (e) {
            passkeyError = toPasskeyError(e).code
        } finally {
            addingPasskey = false
        }
    }

    function formatDate(ms: number): string {
        const d = new Date(ms)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    }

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

            <!-- アカウント情報（名前・メールアドレス） -->
            <section class="space-y-3">
                <h3 class="text-[13px] font-semibold">{p.profileTitle}</h3>
                <form onsubmit={saveProfile} class="space-y-3" novalidate>
                    <Field label={p.nameLabel} for="account-name">
                        <input
                            id="account-name"
                            type="text"
                            autocomplete="name"
                            placeholder={p.namePlaceholder}
                            bind:value={nameInput}
                            oninput={() => (profileSaved = false)}
                            class={inputClass}
                        />
                    </Field>
                    <Field label={p.emailLabel} for="account-email">
                        <input
                            id="account-email"
                            type="email"
                            autocomplete="email"
                            placeholder={p.emailPlaceholder}
                            bind:value={emailInput}
                            oninput={() => (profileSaved = false)}
                            class={inputClass}
                        />
                    </Field>
                    <div class="flex items-center gap-2">
                        <Button type="submit" variant="secondary" size="sm" disabled={savingProfile}>
                            {#if profileSaved}<Check class="size-3.5 text-ok" />{p.profileSaved}{:else}{p.saveProfile}{/if}
                        </Button>
                    </div>
                </form>
            </section>

            <!-- パスキー管理（複数追加・既存パスキーの紐づけ） -->
            <section class="dash-rule space-y-3 border-t pt-5">
                <h3 class="text-[13px] font-semibold">{p.passkeysTitle}</h3>

                {#if passkeyError}
                    <Notice tone="danger" icon={CircleAlert}>{pk.errors[errorKey[passkeyError]]}</Notice>
                {/if}
                {#if passkeyAdded}
                    <Notice tone="ok" icon={Check}>{p.passkeyAdded}</Notice>
                {/if}

                {#if session.passkeys.length > 0}
                    <ul class="divide-y divide-rule rounded-lg border border-rule bg-paper">
                        {#each session.passkeys as entry (entry.prfHash)}
                            <li class="flex items-center justify-between gap-2 px-3 py-2.5">
                                <div class="flex min-w-0 items-center gap-2.5">
                                    <Fingerprint class="size-4 shrink-0 text-ink-3" />
                                    <div class="min-w-0">
                                        <p class="truncate text-[13px] font-medium text-ink">{entry.label}</p>
                                        <p class="text-[11.5px] text-ink-3">{formatDate(entry.createdAt)}</p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onclick={() => session.removePasskey(entry.prfHash)}
                                    aria-label={p.removePasskey}
                                    class="grid size-7 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-danger"
                                >
                                    <Trash2 class="size-3.5" />
                                </button>
                            </li>
                        {/each}
                    </ul>
                {:else}
                    <p class="text-[12.5px] text-ink-3">{p.noPasskeys}</p>
                {/if}

                {#if passkeySupported()}
                    <input
                        type="text"
                        placeholder={p.passkeyLabelPlaceholder}
                        bind:value={passkeyLabel}
                        class={inputClass}
                    />
                    <div class="flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" disabled={addingPasskey} onclick={addNewPasskey}>
                            <Plus class="size-3.5" />{p.addNewPasskey}
                        </Button>
                        <Button variant="secondary" size="sm" disabled={addingPasskey} onclick={linkExistingPasskey}>
                            <Link2 class="size-3.5" />{p.linkExistingPasskey}
                        </Button>
                    </div>
                {/if}
            </section>

            <section class="dash-rule space-y-2 border-t pt-5">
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

            <!-- MCP API キー管理 -->
            <section class="dash-rule space-y-3 border-t pt-5">
                <h3 class="text-[13px] font-semibold">{p.mcp.title}</h3>

                {#if mcpError}
                    <Notice tone="danger" icon={CircleAlert}>{p.mcp.error}</Notice>
                {/if}

                {#if newlyIssuedKey}
                    <div class="space-y-2.5 rounded-lg border border-rule-strong bg-surface p-3.5">
                        <p class="flex items-center gap-1.5 text-[12px] font-medium text-warn">
                            <ShieldAlert class="size-3.5 shrink-0" />{p.mcp.createdOnce}
                        </p>
                        <HashStrip value={newlyIssuedKey.apiKey} class="text-[12px]" />
                        <div class="flex flex-wrap gap-1.5">
                            <CopyButton value={newlyIssuedKey.apiKey} label={p.mcp.copyKey} />
                            <CopyButton
                                value={buildMcpClientConfigJson(window.location.origin, newlyIssuedKey.apiKey)}
                                label={p.mcp.copyConfig}
                            />
                        </div>
                    </div>
                {/if}

                {#if mcpKeys.length > 0}
                    <ul class="divide-y divide-rule rounded-lg border border-rule bg-paper">
                        {#each mcpKeys as entry (entry.keyHash)}
                            <li class="flex items-center justify-between gap-2 px-3 py-2.5">
                                <div class="flex min-w-0 items-center gap-2.5">
                                    <KeyRound class="size-4 shrink-0 text-ink-3" />
                                    <div class="min-w-0">
                                        <p class="truncate text-[13px] font-medium text-ink">{entry.label}</p>
                                        <p class="font-mono text-[11px] text-ink-3">
                                            {entry.keyPrefix} · {entry.scope === "full" ? p.mcp.scopeFull : p.mcp.scopeDraft}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onclick={() => void removeMcpKey(entry.keyHash)}
                                    aria-label={p.mcp.revoke}
                                    class="grid size-7 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-danger"
                                >
                                    <Trash2 class="size-3.5" />
                                </button>
                            </li>
                        {/each}
                    </ul>
                {:else}
                    <p class="text-[12.5px] text-ink-3">{p.mcp.empty}</p>
                {/if}

                <div class="space-y-2">
                    <input
                        type="text"
                        placeholder={p.mcp.labelPlaceholder}
                        bind:value={mcpLabel}
                        class={inputClass}
                    />
                    <select bind:value={mcpScope} class={inputClass}>
                        <option value="draft">{p.mcp.scopeDraft}</option>
                        <option value="full">{p.mcp.scopeFull}</option>
                    </select>
                    <Button variant="secondary" size="sm" disabled={mcpBusy} onclick={() => void createMcpKey()}>
                        <Plus class="size-3.5" />{mcpBusy ? p.mcp.creating : p.mcp.create}
                    </Button>
                </div>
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
