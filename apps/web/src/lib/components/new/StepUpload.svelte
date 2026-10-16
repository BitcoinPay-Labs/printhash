<script lang="ts">
    /*
     * ステップ 1。PDF を選び、ブラウザ内で変換したオンチェーン版を元の PDF と見比べる。
     * 署名の対象は変換後の版なので、見比べたことのチェックがないと先へ進めない。
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FileText from "@lucide/svelte/icons/file-text"
    import FileUp from "@lucide/svelte/icons/file-up"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { untrack } from "svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { sampleDocument } from "#lib/mock/data.js"
    import PagePager from "./PagePager.svelte"

    let {
        view,
        canNext = $bindable(false),
        blocker = $bindable<string | null>(null),
    }: { view: string; canNext?: boolean; blocker?: string | null } = $props()

    /* 状態は表示の初期値にだけ使う。切り替えるとページ側で作り直す */
    const initial = untrack(() => view)
    const u = $derived(i18n.t.newContract.upload)
    const ja = $derived(i18n.locale === "ja")
    const MAX_MB = 20
    const MAX_TITLE = 200

    type Phase = "empty" | "reading" | "converting" | "ready" | "error"
    const initialPhase = (): Phase => {
        if (initial === "reading" || initial === "converting") return initial
        if (initial === "ready" || initial === "warnings") return "ready"
        if (initial === "empty") return "empty"
        return "error"
    }
    let phase = $state<Phase>(initialPhase())
    /* エラーの種類だけを持ち、文言は表示のたびに辞書から引く。言語を切り替えても追従させるため */
    let errorKind = $state<string | null>(initialPhase() === "error" ? initial : null)
    let fileName = $state(sampleDocument.fileName)
    let title = $state(sampleDocument.title)
    let titleTouched = $state(false)
    let tab = $state<"onchain" | "original">("onchain")
    let previewPage = $state(1)
    let ack = $state(false)
    let dragging = $state(false)
    const hasWarnings = initial === "warnings"

    const error = $derived.by(() => {
        const t = i18n.t
        switch (errorKind) {
            case null:
                return null
            case "onlyPdf":
                return { body: u.onlyPdf }
            case "tooLarge":
                return { body: u.tooLarge(MAX_MB) }
            case "password":
                return { title: u.extractFailed, body: t.pdf.extractErrors.PASSWORD }
            case "tooManyRuns":
                return { title: u.extractFailed, body: t.pdf.extractErrors.TOO_MANY_RUNS }
            default:
                return { title: u.extractFailed, body: u.tooComplex }
        }
    })

    const titleError = $derived.by(() => {
        const value = title.trim()
        if (!titleTouched && value) return null
        if (!value) return titleTouched ? i18n.t.newContract.textProblems.EMPTY : null
        if ([...value].length > MAX_TITLE) return i18n.t.newContract.textProblems.TOO_LONG
        return null
    })

    $effect(() => {
        const titleOk = title.trim().length > 0 && [...title.trim()].length <= MAX_TITLE
        canNext = phase === "ready" && ack && titleOk
        blocker = phase === "ready" && !ack ? u.ackRequired : null
    })

    // 本物ではここで PDF を読み、ページごとに変換する。モックでは段階だけを順に見せる
    function accept(file: File) {
        const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
        if (!isPdf) {
            phase = "error"
            errorKind = "onlyPdf"
            return
        }
        if (file.size > MAX_MB * 1024 * 1024) {
            phase = "error"
            errorKind = "tooLarge"
            return
        }
        fileName = file.name
        title = file.name.replace(/\.pdf$/i, "")
        ack = false
        errorKind = null
        phase = "reading"
        setTimeout(() => (phase = "converting"), 600)
        setTimeout(() => (phase = "ready"), 1800)
    }

    function onfile(event: Event) {
        const input = event.currentTarget as HTMLInputElement
        const file = input.files?.[0]
        if (file) accept(file)
        input.value = ""
    }

    function ondrop(event: DragEvent) {
        event.preventDefault()
        dragging = false
        const file = event.dataTransfer?.files?.[0]
        if (file) accept(file)
    }

    const warningItems = $derived([
        {
            title: ja ? "描画できない文字があります" : "Some characters cannot be drawn",
            lines: [u.undrawable(3, sampleDocument.chars), u.pages("2"), u.codePoints("U+2460, U+2461", 3)],
        },
        {
            title: ja ? "注釈は記録されません" : "Annotations are not recorded",
            lines: [u.annotations(2)],
        },
        {
            title: ja ? "罫線と図形を一部省きました" : "Some lines and shapes were omitted",
            lines: [u.graphicsLimit(12000), u.dropped(184)],
        },
        {
            title: ja ? "文字の大きさを調整しました" : "Text sizes were adjusted",
            lines: [u.sizesSnapped(3)],
        },
    ])
</script>

{#snippet dropZone()}
    <label
        class="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-6 py-14 text-center transition-colors {dragging
            ? 'border-shu bg-shu-soft'
            : 'border-rule-strong bg-surface hover:border-ink-3'}"
        ondragover={(event) => {
            event.preventDefault()
            dragging = true
        }}
        ondragleave={() => (dragging = false)}
        {ondrop}
    >
        <span class="grid size-12 place-items-center rounded-full border border-rule-strong bg-paper text-ink-2">
            <FileUp class="size-5" />
        </span>
        <span class="inline-flex h-10 items-center rounded-md bg-ink px-4 text-sm font-medium text-paper">{u.choose}</span>
        <span class="text-[13px] text-ink-3">{u.dropHint}</span>
        <input type="file" accept="application/pdf,.pdf" class="sr-only" onchange={onfile} aria-label={u.fileLabel} />
    </label>
{/snippet}

<div class="space-y-6">
    {#if phase === "empty" || phase === "error"}
        <div class="mx-auto max-w-2xl space-y-4">
            {#if error}
                <Notice tone="danger" icon={TriangleAlert} title={error.title}>
                    {error.body}
                    
                </Notice>
            {/if}
            {@render dropZone()}
        </div>
    {:else if phase === "reading" || phase === "converting"}
        <div class="mx-auto max-w-2xl {cardClass} p-6">
            <div class="flex items-center gap-4">
                <span class="grid size-11 shrink-0 place-items-center rounded-md bg-sunken text-ink-2"><FileText class="size-5" /></span>
                <div class="min-w-0 flex-1">
                    <p class="truncate text-[14px] font-medium">{fileName}</p>
                    <p class="mt-0.5 flex items-center gap-2 text-[13px] text-ink-2" aria-live="polite">
                        <LoaderCircle class="size-3.5 animate-spin" />
                        {phase === "reading" ? u.reading : u.converting(1, sampleDocument.pages)}
                    </p>
                </div>
            </div>
            <div class="mt-5 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                <div
                    class="h-full rounded-full bg-ink transition-[width] duration-500"
                    style:width={phase === "reading" ? "12%" : "55%"}
                ></div>
            </div>
            <!-- 変換を待つあいだも、紙が刷り上がっていく様子が分かるように薄く見せる -->
            <div class="mx-auto mt-6 w-40 opacity-40" aria-hidden="true"><PaperSheet page={1} /></div>
        </div>
    {:else}
        <div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
            <!-- 紙のプレビュー -->
            <section class="min-w-0 space-y-3" aria-labelledby="upload-preview">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <h2 id="upload-preview" class={sectionTitleClass}>{u.previewTitle}</h2>
                    <div class="w-full sm:w-[280px]">
                        <Segmented
                            bind:value={tab}
                            label={u.previewTitle}
                            size="sm"
                            options={[
                                { value: "onchain", label: u.tabOnChain },
                                { value: "original", label: u.tabOriginal },
                            ]}
                        />
                    </div>
                </div>
                <div class="rounded-lg bg-sunken p-4 sm:p-8">
                    <div class="mx-auto max-w-[520px]">
                        <PaperSheet
                            page={previewPage}
                            title={title.trim() || sampleDocument.title}
                            variant={tab === "original" ? "original" : "onchain"}
                        />
                    </div>
                </div>
                <PagePager bind:page={previewPage} total={sampleDocument.pages} />
            </section>

            <!-- 右の操作パネル -->
            <aside class="space-y-5">
                <div class="{cardClass} p-4">
                    <div class="flex items-center gap-3">
                        <span class="grid size-10 shrink-0 place-items-center rounded-md bg-sunken text-ink-2"><FileText class="size-5" /></span>
                        <div class="min-w-0 flex-1">
                            <p class="truncate text-[13.5px] font-medium">{fileName}</p>
                            <p class="font-mono text-[11.5px] text-ink-3">
                                {u.fileInfo(sampleDocument.pages, Math.round(sampleDocument.sizeBytes / 1024))}
                            </p>
                        </div>
                    </div>
                    <label class="{textActionClass} mt-2 cursor-pointer">
                        <FileUp class="size-3.5" />{u.reselect}
                        <input type="file" accept="application/pdf,.pdf" class="sr-only" onchange={onfile} />
                    </label>
                </div>

                <Field label={u.titleLabel} for="contract-title" error={titleError}>
                    <input
                        id="contract-title"
                        class={inputClass}
                        bind:value={title}
                        onblur={() => (titleTouched = true)}
                        aria-invalid={titleError ? "true" : undefined}
                    />
                    <p class="text-right font-mono text-[11px] {[...title].length > MAX_TITLE ? 'text-danger' : 'text-ink-3'}">
                        {i18n.t.newContract.counter([...title].length, MAX_TITLE)}
                    </p>
                </Field>

                <section class="{cardClass} p-4" aria-labelledby="quality">
                    <h2 id="quality" class="text-[14px] font-semibold">{u.qualityTitle}</h2>
                    <p class="mt-1 font-mono text-[12px] text-ink-2">{u.stats(sampleDocument.chars)}</p>
                    {#if hasWarnings}
                        <ul class="mt-3 space-y-2">
                            {#each warningItems as item (item.title)}
                                <li class="rounded-md border border-warn/25 bg-warn-soft px-3 py-2">
                                    <p class="flex items-center gap-2 text-[13px] font-medium text-warn">
                                        <TriangleAlert class="size-3.5 shrink-0" />{item.title}
                                    </p>
                                    {#each item.lines as line (line)}
                                        <p class="mt-0.5 pl-5.5 text-[12px] leading-relaxed text-ink-2">{line}</p>
                                    {/each}
                                </li>
                            {/each}
                        </ul>
                    {:else}
                        <p class="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-ok">
                            <CircleCheck class="mt-0.5 size-4 shrink-0" />{u.noWarnings}
                        </p>
                    {/if}
                    <div class="mt-4 border-t border-rule pt-4">
                        <Checkbox label={u.ack} bind:checked={ack} />
                    </div>
                </section>
            </aside>
        </div>
    {/if}
</div>
