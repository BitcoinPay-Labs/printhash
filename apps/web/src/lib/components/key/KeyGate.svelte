<script lang="ts">
    import ArrowLeft from "@lucide/svelte/icons/arrow-left"
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import EyeOff from "@lucide/svelte/icons/eye-off"
    import Info from "@lucide/svelte/icons/info"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import LocaleToggle from "#lib/components/layout/LocaleToggle.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { inputClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { myKey } from "#lib/mock/data.js"
    import { session } from "#lib/session.svelte.js"
    import SecretBlock from "./SecretBlock.svelte"

    let { contractNote = false }: { contractNote?: boolean } = $props()

    const g = $derived(i18n.t.keyGate)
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

<Dialog open dismissible={false} title={g.title}>
    {#snippet headerExtra()}<LocaleToggle />{/snippet}

    <!-- 契約を開くときだけ、新しく作った鍵では開けないことを 1 行で示す。試して失敗するのを防ぐため -->
    {#if contractNote}
        <p class="flex items-start gap-2 text-[12.5px] text-ink"><Info class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{g.contractNote}</p>
    {/if}

    <div class="mt-4">
        <Segmented
            class="w-full"
            label={g.title}
            bind:value={tab}
            options={[
                { value: "login", label: g.tabLogin },
                { value: "create", label: g.tabCreate },
            ]}
        />
    </div>

    <div class="mt-5">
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
                            class="absolute top-1/2 right-1.5 grid size-8 -translate-y-1/2 place-items-center rounded-sm text-ink-3 hover:bg-sunken hover:text-ink"
                        >
                            {#if visible}<EyeOff class="size-4" />{:else}<Eye class="size-4" />{/if}
                        </button>
                    </div>
                </Field>
                <Button type="submit" size="lg" class="w-full">{g.loginSubmit}</Button>
            </form>
        {:else if !created}
            <div class="space-y-4">
                <Button size="lg" class="w-full" onclick={() => (created = true)}>
                    <KeyRound class="size-4" />{g.createButton}
                </Button>
            </div>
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
    </div>

    <a href="/" class="mt-5 inline-flex items-center gap-1.5 text-[12.5px] text-ink-3 transition-colors hover:text-ink">
        <ArrowLeft class="size-3.5" />{g.backToTop}
    </a>
</Dialog>
