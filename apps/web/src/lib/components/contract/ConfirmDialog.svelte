<script lang="ts">
    /*
     * 応答の確認。送った応答は撤回できないので、送信のボタンだけを強調する。
     * 送信中は閉じられないようにし、段階を縦に並べて今どこにいるかを見せる。
     */
    import Check from "@lucide/svelte/icons/check"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Send from "@lucide/svelte/icons/send"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import Button from "#lib/components/ui/Button.svelte"
    import Dialog from "#lib/components/ui/Dialog.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import { inputClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { DialogKind } from "./mock.js"

    let {
        kind,
        sending = false,
        step = 1,
        onclose,
        onsend,
    }: {
        kind: DialogKind | null
        sending?: boolean
        step?: number
        onclose: () => void
        onsend: (reason: string) => void
    } = $props()

    const c = $derived(i18n.t.contractPage.confirm)
    const ja = $derived(i18n.locale === "ja")
    const id = $props.id()
    let reason = $state("")

    $effect(() => {
        if (kind) reason = ""
    })

    const titles = $derived({ accept: c.acceptTitle, decline: c.declineTitle, cancel: c.cancelTitle })
    /* 撤回できないことと、その応答で失われるものを 1 行で示す */
    const consequence = $derived(
        kind === "decline" ? c.declineNote : kind === "cancel" ? c.cancelNote : c.body,
    )
    const sendLabel = $derived(
        kind === "decline"
            ? ja
                ? "辞退を送信"
                : "Send decline"
            : kind === "cancel"
              ? ja
                  ? "取り下げを送信"
                  : "Send withdrawal"
              : ja
                ? "署名して同意を送信"
                : "Sign and send acceptance",
    )
    const steps = $derived([
        i18n.t.contractPage.progress.check,
        i18n.t.contractPage.progress.submit,
        i18n.t.contractPage.progress.refresh,
    ])
</script>

<Dialog open={kind !== null} title={kind ? titles[kind] : ""} dismissible={!sending} {onclose}>
    {#if sending}
        <ol class="space-y-2 py-2" aria-live="polite">
            {#each steps as label, index (label)}
                <li class="flex items-center gap-3 text-[13.5px] {index > step ? 'text-ink-3' : 'text-ink'}">
                    <span
                        class="grid size-6 shrink-0 place-items-center rounded-full border {index < step
                            ? 'border-ok bg-ok text-paper'
                            : index === step
                              ? 'border-ink'
                              : 'border-rule-strong'}"
                    >
                        {#if index < step}<Check class="size-3.5" strokeWidth={3} />{:else if index === step}<LoaderCircle
                                class="size-3.5 animate-spin"
                            />{/if}
                    </span>
                    {label}
                </li>
            {/each}
        </ol>
    {:else}
        <div class="space-y-5">
            <p class="flex gap-2.5 rounded-md bg-accent-soft px-3 py-2.5 text-[13.5px] text-ink">
                <TriangleAlert class="mt-0.5 size-4 shrink-0 text-accent" />{consequence}
            </p>
            {#if kind !== "accept"}
                <Field label={c.reasonLabel} hint={c.reasonHint} for="{id}-reason">
                    <textarea
                        id="{id}-reason"
                        rows="3"
                        maxlength="200"
                        class="{inputClass} h-auto py-2 leading-relaxed"
                        bind:value={reason}
                    ></textarea>
                </Field>
            {/if}
            <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="ghost" onclick={onclose}>{i18n.t.common.cancel}</Button>
                <Button variant="commit" onclick={() => onsend(reason)}><Send class="size-4" />{sendLabel}</Button>
            </div>
        </div>
    {/if}
</Dialog>
