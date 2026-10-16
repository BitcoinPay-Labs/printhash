<script lang="ts">
    /*
     * PDF と .bsc のダウンロード。未締結の PDF には透かしが入るので、ボタンの文言で区別する。
     * .bsc は持っている人が誰でも中身を読めるため、その 1 行だけを添える。
     */
    import Download from "@lucide/svelte/icons/download"
    import Eye from "@lucide/svelte/icons/eye"
    import Button from "#lib/components/ui/Button.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { RenderModeKey } from "./mock.js"

    let { mode }: { mode: RenderModeKey } = $props()

    const t = $derived(i18n.t)
    const d = $derived(i18n.t.contractPage.downloads)
    const executed = $derived(mode === "EXECUTED")
</script>

<section class="{cardClass} p-5 sm:p-6">
    <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h2 class={sectionTitleClass}>{d.title}</h2>
        <span class="text-[12px] {executed ? 'text-ok' : 'text-ink-3'}">{d.mode(t.renderMode[mode])}</span>
    </div>
    <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
            <Button variant={executed ? "primary" : "secondary"} class="w-full">
                <Download class="size-4" />{executed ? t.download.pdf : d.pdfInvalid}
            </Button>
        </div>
        <div class="space-y-2">
            <Button variant="secondary" class="w-full"><Download class="size-4" />{t.download.bsc}</Button>
            <p class="flex gap-2 text-[12px] leading-relaxed text-warn">
                <Eye class="mt-0.5 size-3.5 shrink-0" />{t.download.bscWarning}
            </p>
        </div>
    </div>
</section>
