<script lang="ts">
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import Check from "@lucide/svelte/icons/check"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import Copy from "@lucide/svelte/icons/copy"
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import Info from "@lucide/svelte/icons/info"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import { fpLong, type GeneratedKey, generatePrivateKey, toHex } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass, pageTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { backupComplete } from "#lib/backup.js"
    import { canUseClipboard, copyText, downloadText } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type PasskeyErrorCode, passkeyContinueAuth, passkeySupported, toPasskeyError } from "#lib/passkey.js"
    import { adoptGeneratedKey, loginWithInput } from "#lib/session.js"
    import { type ResolvedPasskeyAccount, resolvePasskeyAccounts } from "#lib/vault.js"
    import AccountPicker from "./AccountPicker.svelte"
    import SecretBlock from "./SecretBlock.svelte"

    let { contractNote = false }: { contractNote?: boolean } = $props()

    /*
     * besign に合わせ、パスキーでのログインを先に出す。PRF の出力から秘密鍵を作り、無ければその場でパスキーを作る。
     * 秘密鍵を直接使う入口は、切り替えの先に残す
     */
    const errorKey = {
        unsupported: "unsupported",
        "prf-unsupported": "prfUnsupported",
        cancelled: "cancelled",
        failed: "failed",
    } as const satisfies Record<PasskeyErrorCode, string>

    const g = $derived(i18n.t.keyGate)
    const p = $derived(i18n.t.passkey)

    let mode = $state<"passkey" | "key">("passkey")
    let waiting = $state(false)
    let passkeyError = $state<PasskeyErrorCode | null>(null)
    let candidates = $state<ResolvedPasskeyAccount[]>([])

    $effect(() => {
        if (!passkeySupported()) passkeyError = "unsupported"
    })

    async function continueWithPasskey() {
        passkeyError = null
        waiting = true
        try {
            const auth = await passkeyContinueAuth()
            const { accounts } = await resolvePasskeyAccounts(auth)
            if (accounts.length === 0) {
                passkeyError = "failed"
                return
            }
            const single = accounts.length === 1 ? accounts[0] : undefined
            if (single) {
                const r = loginWithInput(single.privHex)
                if (!r.ok) passkeyError = "failed"
                return
            }
            candidates = accounts
        } catch (e) {
            passkeyError = toPasskeyError(e).code
        } finally {
            waiting = false
        }
    }

    function selectAccount(account: ResolvedPasskeyAccount) {
        const r = loginWithInput(account.privHex)
        if (!r.ok) {
            passkeyError = "failed"
            candidates = []
            return
        }
        candidates = []
    }

    let tab = $state<"login" | "create">("login")

    let value = $state("")
    let visible = $state(false)
    let error = $state<string | null>(null)

    function submit(event: SubmitEvent) {
        event.preventDefault()
        const r = loginWithInput(value)
        if (!r.ok) {
            error = i18n.t.keyErrors[r.error.code]
            return
        }
        value = ""
    }

    let created = $state<(GeneratedKey & { readonly pubHex: string; readonly fpLong: string }) | null>(null)
    let createFailed = $state(false)
    let clipboard = $state(false)
    let copied = $state(false)
    let saved = $state(false)
    let saveFailed = $state(false)
    let backedUp = $state(false)
    const done = $derived(backupComplete({ saved, saveFailed, copied, clipboard, confirmed: backedUp }))

    function generate() {
        createFailed = false
        try {
            const key = generatePrivateKey()
            created = { ...key, pubHex: toHex(key.pub33), fpLong: fpLong(key.pub33) }
            clipboard = canUseClipboard()
            copied = false
            saved = false
            saveFailed = false
            backedUp = false
        } catch {
            createFailed = true
        }
    }

    async function copyWif() {
        if (!created) return
        const ok = await copyText(created.wif)
        copied = ok
        if (!ok) clipboard = false
    }

    async function saveWif() {
        if (!created) return
        const method = await downloadText(
            g.backupFile(created.wif, created.pubHex, created.fpLong, new Date().toISOString()),
            `printhash-testnet-key-${created.fpLong.slice(0, 8)}.txt`,
        )
        saved = method !== "failed"
        saveFailed = method === "failed"
    }

    function useCreated() {
        if (!created || !done) return
        adoptGeneratedKey(created)
        created.priv32.fill(0)
        created = null
    }
</script>

<!-- モーダルにせずページの中に置き、ヘッダーの言語の切り替えを使えるままにする -->
{#if candidates.length > 1}
    <AccountPicker accounts={candidates} onselect={selectAccount} oncancel={() => (candidates = [])} />
{:else}
<section class="container-page py-14 sm:py-20" aria-labelledby="key-gate-title">
    <div class="{cardClass} space-y-4 p-5 sm:p-6">
        <h1 id="key-gate-title" class={pageTitleClass}>{mode === "passkey" ? p.title : g.title}</h1>

        <!-- 契約を開くときだけ、新しく作った鍵では開けないことを 1 行で示す。試して失敗するのを防ぐため -->
        {#if contractNote}
            <p class="flex items-start gap-2 text-[12.5px] text-ink">
                <Info class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{mode === "passkey" ? p.contractNote : g.contractNote}
            </p>
        {/if}

        {#if mode === "passkey"}
            {#if passkeyError}
                <Notice tone="danger" icon={CircleAlert}>{p.errors[errorKey[passkeyError]]}</Notice>
            {/if}
            <Button
                size="lg"
                class="w-full"
                disabled={waiting || passkeyError === "unsupported"}
                onclick={continueWithPasskey}
            >
                <Fingerprint class="size-4" />{waiting ? p.waiting : p.continue}
            </Button>
            <!-- パスキーを消すと取り戻せないことだけは、押す前に見えるところに置く -->
            <p class="flex items-start gap-2 text-[12.5px] text-ink-2">
                <ShieldAlert class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{p.loss}
            </p>
        {:else}
            <Segmented
                class="w-full"
                label={g.title}
                bind:value={tab}
                options={[
                    { value: "login", label: g.tabLogin },
                    { value: "create", label: g.tabCreate },
                ]}
            />

            {#if tab === "login"}
                <form onsubmit={submit} class="space-y-4" novalidate>
                    <Field label={g.loginLabel} {error} for="wif">
                        <div class="relative">
                            <input
                                id="wif"
                                type={visible ? "text" : "password"}
                                autocomplete="off"
                                autocapitalize="off"
                                spellcheck={false}
                                placeholder={g.loginPlaceholder}
                                bind:value
                                aria-invalid={error ? true : undefined}
                                oninput={() => (error = null)}
                                class="{inputClass} hash pr-11"
                            />
                            <button
                                type="button"
                                onclick={() => (visible = !visible)}
                                aria-label={visible ? g.hideKey : g.showKey}
                                class="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink"
                            >
                                {#if visible}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
                            </button>
                        </div>
                    </Field>
                    <Button type="submit" size="lg" class="w-full">{g.loginSubmit}</Button>
                </form>
            {:else if !created}
                {#if createFailed}
                    <Notice tone="danger" icon={CircleAlert}>{g.createFailed}</Notice>
                {/if}
                <Button size="lg" class="w-full" onclick={generate}>
                    <KeyRound class="size-4" />{g.createButton}
                </Button>
            {:else}
                <div class="space-y-4">
                    <Notice tone="danger" icon={ShieldAlert}>{g.createWarning}</Notice>

                    <SecretBlock label={g.wifLabel}>
                        <HashStrip value={created.wif} class="text-[12.5px] select-all" />
                        <div class="mt-2 flex flex-wrap gap-1 border-t border-rule pt-2">
                            {#if clipboard}
                                <button type="button" class={textActionClass} onclick={copyWif}>
                                    {#if copied}<Check class="size-3.5 text-ok" />{g.wifCopied}{:else}<Copy
                                            class="size-3.5"
                                        />{g.copyWif}{/if}
                                </button>
                            {/if}
                            <button type="button" class={textActionClass} onclick={saveWif}>
                                {#if saved}<Check class="size-3.5 text-ok" />{g.wifFileSaved}{:else}<Download
                                        class="size-3.5"
                                    />{g.saveWifFile}{/if}
                            </button>
                        </div>
                        {#if !clipboard}
                            <p class="mt-2 text-[12px] text-ink-3">{g.selectHint}</p>
                        {/if}
                    </SecretBlock>

                    <div>
                        <p class="mb-1.5 text-[12.5px] text-ink-3">{g.yourAddress}</p>
                        <HashStrip value={created.pubHex} class="text-[12px] text-ink-2" />
                    </div>

                    <Checkbox label={g.backupConfirm} bind:checked={backedUp} />
                    {#if backedUp && !done}
                        <p class="flex items-start gap-1.5 text-[12px] text-ink" role="alert">
                            <CircleAlert class="mt-[2px] size-3.5 shrink-0 text-danger" />{g.backupRequired}
                        </p>
                    {/if}

                    <Button variant="commit" size="lg" class="w-full" disabled={!done} onclick={useCreated}>
                        {g.createContinue}
                    </Button>
                </div>
            {/if}
        {/if}

        <button
            type="button"
            class="{textActionClass} -ml-2"
            disabled={waiting}
            onclick={() => {
                mode = mode === "passkey" ? "key" : "passkey"
                if (mode === "passkey" && passkeyError !== "unsupported") passkeyError = null
            }}
        >
            {#if mode === "passkey"}<KeyRound class="size-3.5" />{p.usePrivateKey}{:else}<Fingerprint
                    class="size-3.5"
                />{p.usePasskey}{/if}
        </button>

        <div class="border-t border-rule pt-4">
            <a href="/" class="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition-colors hover:text-ink">
                <ArrowLeft class="size-3.5" />{g.backToTop}
            </a>
        </div>
    </div>
</section>
{/if}
