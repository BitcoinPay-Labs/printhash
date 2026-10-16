<script lang="ts">
    /*
     * 手元の元の PDF を、発行者が申告した SHA-256 とサイズに照らす。
     * モックなのでハッシュは計算せず、ファイル名とサイズが申告と同じなら一致とみなす。
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import CircleDashed from "@lucide/svelte/icons/circle-dashed"
    import FileUp from "@lucide/svelte/icons/file-up"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import { buttonClass, cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { sampleDocument } from "#lib/mock/data.js"

    let { preset }: { preset?: "match" | "mismatch" } = $props()

    const o = $derived(i18n.t.contractPage.original)
    const id = $props.id()
    let picked = $state<{ name: string; ok: boolean } | null>(null)

    $effect(() => {
        picked = preset ? { name: preset === "match" ? sampleDocument.fileName : "service-agreement-final.pdf", ok: preset === "match" } : null
    })

    function choose(event: Event) {
        const file = (event.currentTarget as HTMLInputElement).files?.[0]
        if (!file) return
        picked = { name: file.name, ok: file.name === sampleDocument.fileName && file.size === sampleDocument.sizeBytes }
    }
</script>

<section class="{cardClass} p-5 sm:p-6">
    <h2 class={sectionTitleClass}>{o.title}</h2>

    <div class="mt-3" aria-live="polite">
        {#if picked?.ok}
            <p class="flex gap-2 rounded-md bg-ok-soft px-3 py-2.5 text-[13px] text-ok">
                <CircleCheck class="mt-0.5 size-4 shrink-0" />{o.match(picked.name)}
            </p>
        {:else if picked}
            <p class="flex gap-2 rounded-md bg-danger-soft px-3 py-2.5 text-[13px] text-danger" role="alert">
                <TriangleAlert class="mt-0.5 size-4 shrink-0" />{o.mismatch(picked.name)}
            </p>
        {:else}
            <p class="flex gap-2 text-[13px] text-ink-3"><CircleDashed class="mt-0.5 size-4 shrink-0" />{o.notChecked}</p>
        {/if}
    </div>

    <dl class="mt-2">
        <KeyValue label={o.fileName}>{sampleDocument.fileName}</KeyValue>
        <KeyValue label={o.size}>{o.bytes(sampleDocument.sizeBytes)}</KeyValue>
        <KeyValue label="SHA-256"><HashStrip value={sampleDocument.sha256} class="text-[12px]" /></KeyValue>
    </dl>

    <label for="{id}-file" class="{buttonClass('secondary', 'md', 'mt-3 w-full cursor-pointer sm:w-auto')}">
        <FileUp class="size-4" />{o.choose}
    </label>
    <input id="{id}-file" type="file" accept="application/pdf" class="sr-only" onchange={choose} />
</section>
