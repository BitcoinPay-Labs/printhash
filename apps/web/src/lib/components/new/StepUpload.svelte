<script lang="ts">
    /*
     * ステップ 1。PDF を選び、ブラウザ内で変換したオンチェーン版を元の PDF と見比べる（SPEC §8.2、§9.1）。
     * 署名の対象は変換後の版なので、警告があるときは見比べたことのチェックがないと先へ進めない
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import CircleX from "@lucide/svelte/icons/circle-x"
    import FileText from "@lucide/svelte/icons/file-text"
    import FileUp from "@lucide/svelte/icons/file-up"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { charCount, TITLE_MAX_CHARS } from "@printhash/bsc"
    import type { QualityError, QualityWarning } from "@printhash/pdf"
    import Button from "#lib/components/ui/Button.svelte"
    import Checkbox from "#lib/components/ui/Checkbox.svelte"
    import Field from "#lib/components/ui/Field.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import { cardClass, inputClass, sectionTitleClass, textActionClass } from "#lib/components/ui/styles.js"
    import { classifyRenderError, getBundledFont } from "#lib/contract-render.js"
    import { previewRenderInput } from "#lib/contract/render-input.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import type { Messages } from "#lib/i18n/types.js"
    import { checkMetaText, type DraftPdf, defaultTitle, draftPreviewContract } from "#lib/new/draft.js"
    import { clearDone, newContractStore, updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import DraftPreview from "./DraftPreview.svelte"

    /* 変換はブラウザの中で行うので、大きすぎるファイルはタブを止める */
    const MAX_PDF_BYTES = 50 * 1024 * 1024

    type Load =
        | { kind: "idle" }
        | { kind: "reading" }
        | { kind: "converting"; done: number; total: number }
        | { kind: "error"; message: (t: Messages) => string }

    const u = $derived(i18n.t.newContract.upload)
    const draft = $derived(newContract.draft)
    const pdf = $derived(draft.pdf)

    let load = $state<Load>({ kind: "idle" })
    let tab = $state<"onchain" | "original">("onchain")
    let page = $state(1)
    let dragging = $state(false)
    let replaceTarget = $state<File | null>(null)
    let run = 0
    let ctrl: AbortController | null = null
    const busy = $derived(load.kind === "reading" || load.kind === "converting")

    $effect(() => () => {
        run++
        ctrl?.abort()
    })

    const previewInput = $derived.by(() => {
        const key = session.key
        if (!pdf || !key) return null
        return previewRenderInput(
            draftPreviewContract(pdf, { title: pdf.fileName, issuerPub33: key.pub33, locale: newContract.docLocale }),
        )
    })

    function extractErrorText(e: unknown): (t: Messages) => string {
        const name = (e as { name?: unknown } | null)?.name
        if (name === "PdfTooComplexError") return (t) => t.newContract.upload.tooComplex
        if (name === "PdfExtractError") {
            const code = (e as { code?: unknown }).code
            if (code === "PASSWORD" || code === "INVALID_PDF" || code === "TOO_MANY_PAGES" || code === "TOO_MANY_RUNS")
                return (t) => t.pdf.extractErrors[code]
        }
        const r = classifyRenderError(e)
        if (r.kind === "timeout") return (t) => t.pdf.timeout
        if (r.kind === "font") return (t) => t.pdf.fontFetch
        if (r.kind === "font-integrity") return (t) => t.pdf.fontIntegrity
        return (t) => t.newContract.upload.extractFailed
    }

    function choose(file: File | undefined) {
        if (!file || busy) return
        if (!(file.type === "application/pdf" || /\.pdf$/i.test(file.name))) {
            load = { kind: "error", message: (t) => t.newContract.upload.onlyPdf }
            return
        }
        if (file.size > MAX_PDF_BYTES) {
            load = { kind: "error", message: (t) => t.newContract.upload.tooLarge(MAX_PDF_BYTES / (1024 * 1024)) }
            return
        }
        const current = newContractStore.getState().draft
        // 置いた欄と記入を消すことになるので、確かめてから読み込む
        if (current.fields.length > 0 || Object.keys(current.fills).length > 0) {
            replaceTarget = file
            return
        }
        void convert(file)
    }

    async function convert(file: File) {
        replaceTarget = null
        const mine = ++run
        ctrl?.abort()
        const c = new AbortController()
        ctrl = c
        load = { kind: "reading" }
        try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            if (mine !== run) return
            load = { kind: "converting", done: 0, total: 0 }
            const [{ extractPdf }, font] = await Promise.all([import("@printhash/pdf"), getBundledFont()])
            if (mine !== run || c.signal.aborted) return
            const result = await extractPdf(bytes, {
                font,
                fileName: file.name,
                signal: c.signal,
                onProgress: (done, total) => {
                    if (mine === run) load = { kind: "converting", done, total }
                },
            })
            if (mine !== run || c.signal.aborted) return
            const next: DraftPdf = {
                bytes,
                fileName: file.name,
                pages: result.pages,
                text: result.text,
                graphics: result.graphics,
                source: result.source,
                quality: result.quality,
            }
            clearDone()
            updateDraft((d) => {
                const prevDefault = d.pdf ? defaultTitle(d.pdf.fileName) : ""
                const keepTitle = d.title !== "" && d.title !== prevDefault
                return {
                    ...d,
                    pdf: next,
                    title: keepTitle ? d.title : defaultTitle(file.name),
                    qualityAck: false,
                    fields: [],
                    fills: {},
                }
            })
            page = 1
            tab = "onchain"
            load = { kind: "idle" }
        } catch (e) {
            if (mine !== run) return
            const aborted = (e as { name?: unknown } | null)?.name === "AbortError" || c.signal.aborted
            load = aborted ? { kind: "idle" } : { kind: "error", message: extractErrorText(e) }
        } finally {
            if (ctrl === c) ctrl = null
        }
    }

    function cancel() {
        run++
        ctrl?.abort()
        ctrl = null
        load = { kind: "idle" }
    }

    function onfile(event: Event) {
        const input = event.currentTarget as HTMLInputElement
        choose(input.files?.[0])
        input.value = ""
    }

    function ondrop(event: DragEvent) {
        event.preventDefault()
        dragging = false
        choose(event.dataTransfer?.files?.[0])
    }

    const titleProblem = $derived(pdf ? checkMetaText(draft.title, 1, TITLE_MAX_CHARS) : null)

    const MAX_LISTED = 12
    function listOf(xs: ReadonlyArray<string | number>): string {
        return xs.length > MAX_LISTED ? `${xs.slice(0, MAX_LISTED).join(", ")}, …` : xs.join(", ")
    }

    function errorDetail(e: QualityError): string | null {
        return e.code === "E2" ? u.undrawable(e.undrawable, e.chars) : null
    }

    function warningDetail(w: QualityWarning): string {
        switch (w.code) {
            case "W1":
            case "W2":
                return u.pages(listOf(w.pages))
            case "W3":
                return `${u.pages(listOf(w.pages))} · ${u.codePoints(listOf(w.codePoints), w.total)}`
            case "W4":
                return `${u.pages(listOf(w.pages))} · ${u.annotations(w.annotations.length)}`
            case "DROPPED":
                return `${u.pages(listOf(w.pages))} · ${u.dropped(w.items.length)}`
            case "GRAPHICS_LIMIT":
                return u.graphicsLimit(w.count)
            case "SIZES_SNAPPED":
                return u.sizesSnapped(w.runs)
        }
    }
</script>

{#snippet dropZone()}
    <label
        class="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-6 py-14 text-center transition-colors {dragging
            ? 'border-accent bg-accent-soft'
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
    {#if replaceTarget}
        <Notice tone="warn" icon={TriangleAlert}>
            {u.replaceConfirm}
            <span class="mt-2 flex gap-2">
                <Button size="sm" onclick={() => replaceTarget && convert(replaceTarget)}>{i18n.t.common.continue}</Button>
                <Button size="sm" variant="ghost" onclick={() => (replaceTarget = null)}>{i18n.t.common.cancel}</Button>
            </span>
        </Notice>
    {/if}

    {#if busy}
        <div class="mx-auto max-w-2xl {cardClass} p-6">
            <div class="flex items-center gap-4">
                <span class="grid size-11 shrink-0 place-items-center rounded-md bg-sunken text-ink-2"><FileText class="size-5" /></span>
                <div class="min-w-0 flex-1">
                    <p class="mt-0.5 flex items-center gap-2 text-[13px] text-ink-2" aria-live="polite">
                        <LoaderCircle class="size-3.5 animate-spin" />
                        {load.kind === "converting" && load.total > 0 ? u.converting(load.done, load.total) : u.reading}
                    </p>
                </div>
                <Button variant="ghost" size="sm" onclick={cancel}>{i18n.t.common.cancel}</Button>
            </div>
            <div class="mt-5 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                <div
                    class="h-full rounded-full bg-ink transition-[width] duration-500"
                    style:width={load.kind === "converting" && load.total > 0
                        ? `${Math.max(12, (load.done / load.total) * 100)}%`
                        : "12%"}
                ></div>
            </div>
        </div>
    {:else if !pdf}
        <div class="mx-auto max-w-2xl space-y-4">
            {#if load.kind === "error"}
                <Notice tone="danger" icon={TriangleAlert}>{load.message(i18n.t)}</Notice>
            {/if}
            {@render dropZone()}
        </div>
    {:else}
        <div class="grid gap-8">
            {#if previewInput}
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
                    <DraftPreview {pdf} input={previewInput} mode={tab} bind:page />
                </section>
            {/if}

            <aside class="space-y-5">
                {#if load.kind === "error"}
                    <Notice tone="danger" icon={TriangleAlert}>{load.message(i18n.t)}</Notice>
                {/if}
                <div class="{cardClass} p-4">
                    <div class="flex items-center gap-3">
                        <span class="grid size-10 shrink-0 place-items-center rounded-md bg-sunken text-ink-2"><FileText class="size-5" /></span>
                        <div class="min-w-0 flex-1">
                            <p class="truncate text-[13.5px] font-medium">{pdf.fileName}</p>
                            <p class="font-mono text-[11.5px] text-ink-3">
                                {u.fileInfo(pdf.pages.length, Math.max(1, Math.round(pdf.bytes.length / 1024)))}
                            </p>
                        </div>
                    </div>
                    <label class="{textActionClass} mt-2 cursor-pointer">
                        <FileUp class="size-3.5" />{u.reselect}
                        <input type="file" accept="application/pdf,.pdf" class="sr-only" onchange={onfile} />
                    </label>
                </div>

                <Field
                    label={u.titleLabel}
                    for="contract-title"
                    error={titleProblem ? i18n.t.newContract.textProblems[titleProblem] : null}
                >
                    <input
                        id="contract-title"
                        class={inputClass}
                        value={draft.title}
                        oninput={(event) => {
                            const value = event.currentTarget.value
                            updateDraft((d) => ({ ...d, title: value }))
                        }}
                        aria-invalid={titleProblem ? "true" : undefined}
                    />
                    <p
                        class="text-right font-mono text-[11px] {charCount(draft.title.trim()) > TITLE_MAX_CHARS
                            ? 'text-danger'
                            : 'text-ink-3'}"
                    >
                        {i18n.t.newContract.counter(charCount(draft.title.trim()), TITLE_MAX_CHARS)}
                    </p>
                </Field>

                <section class="{cardClass} p-4" aria-labelledby="quality">
                    <h2 id="quality" class="text-[14px] font-semibold">{u.qualityTitle}</h2>
                    <p class="mt-1 font-mono text-[12px] text-ink-2">{u.stats(pdf.quality.charCount)}</p>
                    {#if pdf.quality.errors.length > 0}
                        <ul class="mt-3 space-y-2" role="alert">
                            {#each pdf.quality.errors as e (e.code)}
                                {@const detail = errorDetail(e)}
                                <li class="rounded-md border border-danger px-3 py-2">
                                    <p class="flex items-center gap-2 text-[13px] font-medium text-ink">
                                        <CircleX class="size-3.5 shrink-0 text-danger" />{u.qualityTitles[e.code]}
                                    </p>
                                    {#if detail}<p class="mt-0.5 pl-5.5 text-[12px] leading-relaxed text-ink-2">{detail}</p>{/if}
                                </li>
                            {/each}
                        </ul>
                    {/if}
                    {#if pdf.quality.warnings.length > 0}
                        <ul class="mt-3 space-y-2">
                            {#each pdf.quality.warnings as w (w.code)}
                                <li class="rounded-md border border-warn/25 bg-warn-soft px-3 py-2">
                                    <p class="flex items-center gap-2 text-[13px] font-medium text-warn">
                                        <TriangleAlert class="size-3.5 shrink-0" />{u.qualityTitles[w.code]}
                                    </p>
                                    <p class="mt-0.5 pl-5.5 text-[12px] leading-relaxed text-ink-2">{warningDetail(w)}</p>
                                </li>
                            {/each}
                        </ul>
                    {/if}
                    {#if pdf.quality.errors.length === 0 && pdf.quality.warnings.length === 0}
                        <p class="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-ok">
                            <CircleCheck class="mt-0.5 size-4 shrink-0" />{u.noWarnings}
                        </p>
                    {/if}
                    {#if pdf.quality.errors.length === 0 && pdf.quality.warnings.length > 0}
                        <div class="mt-4 border-t border-rule pt-4">
                            <Checkbox
                                label={u.ack}
                                bind:checked={() => draft.qualityAck, (v) => updateDraft((d) => ({ ...d, qualityAck: v }))}
                            />
                        </div>
                    {/if}
                </section>
            </aside>
        </div>
    {/if}
</div>
