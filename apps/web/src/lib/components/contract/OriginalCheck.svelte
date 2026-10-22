<script lang="ts">
    /*
     * 手元の元の PDF を、発行者が申告した SHA-256 とサイズに照らす（SPEC §8.3）。ファイルは送らず、署名にも関わらない
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FileUp from "@lucide/svelte/icons/file-up"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { type Source, toHex } from "@printhash/bsc"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import { buttonClass, cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { compareOriginalPdf, sha256Bytes } from "#lib/c/logic.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { source }: { source: Source } = $props()

    const o = $derived(i18n.t.contractPage.original)
    const id = $props.id()
    let picked = $state<{ name: string; ok: boolean } | "error" | null>(null)

    async function choose(event: Event) {
        const input = event.currentTarget as HTMLInputElement
        const file = input.files?.[0]
        input.value = ""
        if (!file) return
        try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            const hash = await sha256Bytes(bytes)
            picked = { name: file.name, ok: compareOriginalPdf(hash, bytes.length, source) === "match" }
        } catch {
            picked = "error"
        }
    }
</script>

<section class="{cardClass} p-5 sm:p-6">
    <h2 class={sectionTitleClass}>{o.title}</h2>

    <div class="mt-3" aria-live="polite">
        {#if picked === "error"}
            <p class="flex gap-2 text-[13px] text-ink" role="alert">
                <TriangleAlert class="mt-0.5 size-4 shrink-0 text-danger" />{o.readFailed}
            </p>
        {:else if picked?.ok}
            <p class="flex gap-2 text-[13px] text-ink">
                <CircleCheck class="mt-0.5 size-4 shrink-0 text-ok" />{o.match(picked.name)}
            </p>
        {:else if picked}
            <p class="flex gap-2 text-[13px] text-ink" role="alert">
                <TriangleAlert class="mt-0.5 size-4 shrink-0 text-danger" />{o.mismatch(picked.name)}
            </p>
        {/if}
    </div>

    <dl class="mt-2">
        <KeyValue label={o.fileName}>{source.fileName || i18n.t.common.none}</KeyValue>
        <KeyValue label={o.size}>{o.bytes(source.pdfSize)}</KeyValue>
        <KeyValue label="SHA-256"><HashStrip value={toHex(source.pdfSha256)} class="text-[12px]" /></KeyValue>
    </dl>
    <p class="mt-2 text-[11.5px] text-ink-3">{o.declared}</p>

    <label for="{id}-file" class={buttonClass("secondary", "md", "mt-3 w-full cursor-pointer sm:w-auto")}>
        <FileUp class="size-4" />{o.choose}
    </label>
    <input id="{id}-file" type="file" accept="application/pdf,.pdf" class="sr-only" onchange={choose} />
</section>
