<script lang="ts">
    /*
     * ステップ 6。記録が済んだ契約書を見せ、相手に送るリンクを渡す。
     */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import FilePlus from "@lucide/svelte/icons/file-plus"
    import Share2 from "@lucide/svelte/icons/share-2"
    import Timer from "@lucide/svelte/icons/timer"
    import Button from "#lib/components/ui/Button.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, pageTitleClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { sampleDocument } from "#lib/mock/data.js"
    import { draftTxid } from "./mock.js"

    const d = $derived(i18n.t.newContract.done)
    const link = $derived(`https://printhash.vercel.app/c#${draftTxid}`)
    const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function"

    async function share() {
        try {
            await navigator.share({ title: d.shareTitle, text: d.shareText(sampleDocument.title), url: link })
        } catch {
            // 共有シートを閉じただけのときも何もしない
        }
    }
</script>

<div>

    <div class="min-w-0 space-y-7">
        <div>
            <h1 class={pageTitleClass}>{d.title}</h1>
            <p class="mt-1 text-[13.5px] text-ink-2">{sampleDocument.title}</p>
        </div>

        <section class="space-y-2" aria-labelledby="done-address">
            <div class="flex items-center justify-between gap-2">
                <h2 id="done-address" class={sectionTitleClass}>{d.address}</h2>
                <CopyButton value={draftTxid} label={d.copyAddress} />
            </div>
            <div class="{cardClass} px-4 py-3"><HashStrip value={draftTxid} /></div>
        </section>

        <section class="space-y-2" aria-labelledby="done-link">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 id="done-link" class={sectionTitleClass}>{d.shareLink}</h2>
                <div class="flex items-center gap-1">
                    <CopyButton value={link} label={d.copyLink} />
                    {#if canShare}
                        <button type="button" class={textActionClass} onclick={share}>
                            <Share2 class="size-3.5" />{i18n.t.common.share}
                        </button>
                    {/if}
                </div>
            </div>
            <p class="{cardClass} hash px-4 py-3 text-[12.5px] leading-relaxed text-ink-2">{link}</p>
        </section>

        <p class="flex items-start gap-2 text-[12.5px] text-ink-3">
            <Timer class="mt-0.5 size-3.5 shrink-0" />{d.propagation}
        </p>

        <div class="flex flex-wrap gap-2">
            <Button href="/c#{draftTxid}" size="lg">{d.openContract}<ArrowRight class="size-4" /></Button>
            <Button href="/new?step=1" variant="secondary" size="lg"><FilePlus class="size-4" />{d.another}</Button>
        </div>
    </div>
</div>

