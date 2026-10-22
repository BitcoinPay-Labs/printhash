<script lang="ts">
    /* 押したときに PDF を作って保存する。保存できなかったときだけ 1 行で知らせる */
    import Download from "@lucide/svelte/icons/download"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import type { RenderInput } from "@printhash/bsc"
    import Button from "#lib/components/ui/Button.svelte"
    import type { ButtonVariant } from "#lib/components/ui/styles.js"
    import { saveContractPdf } from "#lib/contract/downloads.js"
    import type { DownloadMethod } from "#lib/download.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let {
        input,
        title,
        txid,
        screenPdf = null,
        label,
        variant = "secondary",
        class: className = "",
    }: {
        input: RenderInput
        title: string
        txid: string | null
        screenPdf?: Uint8Array | null
        label?: string
        variant?: ButtonVariant
        class?: string
    } = $props()

    let busy = $state(false)
    let result = $state<DownloadMethod | "error" | null>(null)

    async function save() {
        busy = true
        result = null
        try {
            result = await saveContractPdf(input, title, txid, screenPdf)
        } catch {
            result = "error"
        } finally {
            busy = false
        }
    }
</script>

<div class="space-y-1.5 {className}">
    <Button {variant} class="w-full" disabled={busy} onclick={save}>
        {#if busy}<LoaderCircle class="size-4 animate-spin" />{:else}<Download class="size-4" />{/if}{label ??
            i18n.t.download.pdf}
    </Button>
    {#if result === "new-tab"}
        <p class="text-[12px] text-ink-3" role="status">{i18n.t.download.viaNewTab}</p>
    {:else if result === "failed" || result === "error"}
        <p class="text-[12px] text-ink" role="alert">{i18n.t.download.failed}</p>
    {/if}
</div>
