<script lang="ts">
    /*
     * .bsc ファイルを開くカード。検証はまだ実装しないので、選んだファイルの大きさで
     * 大きすぎる場合だけを分け、それ以外は少し待ってから確認済みの結果を見せる。
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FileArchive from "@lucide/svelte/icons/file-archive"
    import FileWarning from "@lucide/svelte/icons/file-warning"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import ShieldAlert from "@lucide/svelte/icons/shield-alert"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Badge from "#lib/components/ui/Badge.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { buttonClass, cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { contracts, shortHash } from "#lib/mock/data.js"
    import { BSC_MAX_BYTES, type BscView } from "./mock.js"

    let { view = $bindable() }: { view: BscView } = $props()

    const d = $derived(i18n.t.dashboard)
    const b = $derived(i18n.t.bsc)
    const id = $props.id()
    const sample = contracts[1]

    let timer: ReturnType<typeof setTimeout> | undefined

    function choose(event: Event) {
        const input = event.currentTarget as HTMLInputElement
        const file = input.files?.[0]
        // 同じファイルをもう一度選んでも change が届くように、選択を空に戻しておく
        input.value = ""
        if (!file) return
        clearTimeout(timer)
        if (file.size > BSC_MAX_BYTES) {
            view = { kind: "tooLarge" }
            return
        }
        view = { kind: "opening", fileName: file.name }
        timer = setTimeout(() => (view = { kind: "confirmed", fileName: file.name }), 900)
    }

    function close() {
        clearTimeout(timer)
        view = { kind: "idle" }
    }

    $effect(() => () => clearTimeout(timer))
</script>

<section class="{cardClass} p-5" aria-labelledby="{id}-title" aria-busy={view.kind === "opening"}>
    <h2 id="{id}-title" class="flex items-center gap-2 {sectionTitleClass}">
        <FileArchive class="size-3.5 text-ink-3" />{d.bscTitle}
    </h2>

    {#if view.kind === "confirmed" || view.kind === "mismatch"}
        {@const ok = view.kind === "confirmed"}
        <div class="mt-4 rounded-md border border-rule">
            <div class="flex items-center justify-between gap-3 border-b border-rule px-4 py-2.5">
                <p class="text-[12.5px] font-medium text-ink-2">{d.bscResultTitle}</p>
                <Badge tone={ok ? "ok" : "warn"} dot>{ok ? b.confirmed : b.notConfirmed}</Badge>
            </div>
            <div class="px-4 py-1">
                <p class="hash truncate pt-3 text-[12.5px] text-ink-3" title={view.fileName}>{view.fileName}</p>
                <dl>
                    {#if sample}
                        <KeyValue label={d.listTitle}>{sample.title}</KeyValue>
                        {#if ok}
                            <KeyValue label={i18n.locale === "ja" ? "状態" : "Status"}>
                                <StatusBadge status={sample.status} />
                            </KeyValue>
                        {/if}
                        <KeyValue label={d.openLabel}>
                            <span class="hash text-[12.5px]" title={sample.txid}>{shortHash(sample.txid)}</span>
                        </KeyValue>
                    {/if}
                    <KeyValue label={i18n.locale === "ja" ? "チェーンとの照合" : "Chain check"}>
                        <span class="inline-flex items-start gap-1.5 text-ink">
                            {#if ok}<CircleCheck class="mt-0.5 size-3.5 shrink-0 text-ok" />{:else}<FileWarning class="mt-0.5 size-3.5 shrink-0 text-danger" />{/if}
                            {ok ? b.chainCheck.CONFIRMED : b.chainCheck.TX1_MISMATCH}
                        </span>
                    </KeyValue>
                </dl>
            </div>
        </div>
        <div class="mt-3 space-y-3">
            {#if !ok}
                <Notice tone="danger" icon={ShieldAlert}>{b.errors.CONTRACT_MISMATCH}</Notice>
            {/if}
            <Notice tone="warn" icon={TriangleAlert}>{b.readableWarning}</Notice>
        </div>
        <Button variant="ghost" size="sm" class="mt-3" onclick={close}>{d.bscClose}</Button>
    {:else if view.kind === "opening"}
        <p class="mt-4 flex items-center gap-2.5 rounded-md border border-dashed border-rule-strong px-4 py-3 text-[13px] text-ink-2" role="status">
            <LoaderCircle class="size-4 shrink-0 animate-spin text-note" />
            <span class="min-w-0">
                {d.bscOpening}
                <span class="hash mt-0.5 block truncate text-[12px] text-ink-3">{view.fileName}</span>
            </span>
        </p>
    {:else}
        {#if view.kind === "tooLarge"}
            <Notice tone="danger" icon={FileWarning} class="mt-4">{d.bscTooLarge}</Notice>
        {/if}
        <label class="{buttonClass('secondary', 'md', 'mt-4 w-full cursor-pointer')} focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--focus)]">
            <input type="file" accept=".bsc" class="sr-only" onchange={choose} />
            <FileArchive class="size-4" />{d.bscChoose}
        </label>
    {/if}
</section>
