<script lang="ts">
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import CircleAlert from "@lucide/svelte/icons/circle-alert"
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
    import Fingerprint from "@lucide/svelte/icons/fingerprint"
    import Info from "@lucide/svelte/icons/info"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import { page } from "$app/state"
    import StatePicker from "#lib/components/dev/StatePicker.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass, pageTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { myKey } from "#lib/mock/data.js"
    import { session } from "#lib/session.svelte.js"
    import SecretBlock from "./SecretBlock.svelte"

    let { contractNote = false }: { contractNote?: boolean } = $props()

    /*
     * besign の feat/bsv-onchain-contracts に合わせ、パスキーでのログインを先に出す。
     * 本物はパスキーの PRF の出力から秘密鍵を作るが、ここでは押すと少し待ってモックの鍵でログインする。
     * 秘密鍵を直接使う入口は、切り替えの先に残す
     */
    type PasskeyState = "idle" | "waiting" | "unsupported" | "prf-unsupported" | "cancelled" | "failed" | "private-key"
    type PasskeyError = "unsupported" | "prfUnsupported" | "cancelled" | "failed"

    const passkeyStates: { value: PasskeyState; group: "keyGate" }[] = (
        ["idle", "waiting", "unsupported", "prf-unsupported", "cancelled", "failed", "private-key"] as const
    ).map((value) => ({ value, group: "keyGate" }))

    const errorByState: Partial<Record<PasskeyState, PasskeyError>> = {
        unsupported: "unsupported",
        "prf-unsupported": "prfUnsupported",
        cancelled: "cancelled",
        failed: "failed",
    }

    const g = $derived(i18n.t.keyGate)
    const p = $derived(i18n.t.passkey)
    const preview = $derived((page.url.searchParams.get("passkey") ?? "idle") as PasskeyState)

    let mode = $state<"passkey" | "key">("passkey")
    let waiting = $state(false)
    let passkeyError = $state<PasskeyError | null>(null)
    let timer: ReturnType<typeof setTimeout> | undefined

    /* 状態のパネルで選んだ状態を、そのまま初期値にする */
    $effect(() => {
        clearTimeout(timer)
        mode = preview === "private-key" ? "key" : "passkey"
        waiting = preview === "waiting"
        passkeyError = errorByState[preview] ?? null
    })

    $effect(() => () => clearTimeout(timer))

    function continueWithPasskey() {
        passkeyError = null
        waiting = true
        timer = setTimeout(() => session.login(), 900)
    }
    let tab = $state<"login" | "create">("login")

    let value = $state("")
    let visible = $state(false)
    let error = $state<string | null>(null)

    let created = $state(false)
    let backedUp = $state(false)

    function submit(event: SubmitEvent) {
        event.preventDefault()
        if (!value.trim()) {
            error = i18n.t.keyErrors.EMPTY
            return
        }
        session.login()
    }
</script>

<!-- モーダルにせずページの中に置き、ヘッダーの言語の切り替えを使えるままにする -->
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
                <Notice tone="danger" icon={CircleAlert}>{p.errors[passkeyError]}</Notice>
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
                <form onsubmit={submit} class="space-y-4">
                    <Field label={g.loginLabel} {error} for="wif">
                        <div class="relative">
                            <input
                                id="wif"
                                type={visible ? "text" : "password"}
                                autocomplete="off"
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
                <Button size="lg" class="w-full" onclick={() => (created = true)}>
                    <KeyRound class="size-4" />{g.createButton}
                </Button>
            {:else}
                <div class="space-y-4">
                    <Notice tone="danger" icon={ShieldAlert}>{g.createWarning}</Notice>

                    <SecretBlock label={g.wifLabel}>
                        <HashStrip value={myKey.wif} class="text-[12.5px]" />
                        <div class="mt-2 flex flex-wrap gap-1 border-t border-rule pt-2">
                            <CopyButton value={myKey.wif} label={g.copyWif} />
                            <button type="button" class={textActionClass}><Download class="size-3.5" />{g.saveWifFile}</button>
                        </div>
                    </SecretBlock>

                    <div>
                        <p class="mb-1.5 text-[12.5px] text-ink-3">{g.yourAddress}</p>
                        <HashStrip value={myKey.pub} class="text-[12px] text-ink-2" />
                    </div>

                    <Checkbox label={g.backupConfirm} bind:checked={backedUp} />

                    <Button variant="commit" size="lg" class="w-full" disabled={!backedUp} onclick={() => session.login()}>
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
                passkeyError = null
            }}
        >
            {#if mode === "passkey"}<KeyRound class="size-3.5" />{p.usePrivateKey}{:else}<Fingerprint class="size-3.5" />{p.usePasskey}{/if}
        </button>

        <div class="border-t border-rule pt-4">
            <a href="/" class="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition-colors hover:text-ink">
                <ArrowLeft class="size-3.5" />{g.backToTop}
            </a>
        </div>
    </div>
</section>

<StatePicker states={passkeyStates} labels={i18n.t.dev.keyGate} title={i18n.t.dev.pages.keyGate} param="passkey" class="right-4" />
