<script lang="ts">
    /*
     * ステップ 1。自然文メッセージから契約書 PDF を自動生成するか、手元の PDF を選んで
     * ブラウザ内でオンチェーン版へ変換し、プレビューを確認する（SPEC §8.2、§9.1）
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import CircleX from "@lucide/svelte/icons/circle-x"
    import FileText from "@lucide/svelte/icons/file-text"
    import FileUp from "@lucide/svelte/icons/file-up"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import Sparkles from "@lucide/svelte/icons/sparkles"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import {
        charCount,
        type ContractPromptSpec,
        decodeDraftPromptParam,
        FieldType,
        Locale,
        Party,
        parsePromptToContractSpec,
        type TaxMode,
        TITLE_MAX_CHARS,
    } from "@printhash/bsc"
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
    import {
        checkMetaText,
        type DraftField,
        type DraftPdf,
        defaultTitle,
        draftPreviewContract,
    } from "#lib/new/draft.js"
    import { clearDone, newContractStore, updateDraft } from "#lib/new/draft-store.js"
    import { newContract } from "#lib/new/state.svelte.js"
    import { session } from "#lib/session.svelte.js"
    import DraftPreview from "./DraftPreview.svelte"

    /* 変換はブラウザの中で行うので、大きすぎるファイルはタブを止める */
    const MAX_PDF_BYTES = 50 * 1024 * 1024

    type Load =
        | { kind: "idle" }
        | { kind: "reading" }
        | { kind: "generating" }
        | { kind: "converting"; done: number; total: number }
        | { kind: "error"; message: (t: Messages) => string }

    const u = $derived(i18n.t.newContract.upload)
    const pr = $derived(i18n.t.newContract.upload.prompt)
    const draft = $derived(newContract.draft)
    const pdf = $derived(draft.pdf)

    let mode = $state<"prompt" | "upload">("prompt")
    let promptInput = $state("")
    let activeSpec = $state<ContractPromptSpec | null>(null)
    let workInput = $state("")
    let amountInput = $state("")
    let taxMode = $state<TaxMode>("tax_included")
    let paymentMethodInput = $state("")
    let deliveryDueInput = $state("")
    let paymentDueInput = $state("")

    let load = $state<Load>({ kind: "idle" })
    let tab = $state<"onchain" | "original">("onchain")
    let page = $state(1)
    let dragging = $state(false)
    let replaceTarget = $state<File | null>(null)
    let run = 0
    let ctrl: AbortController | null = null
    let draftParamHandled = false
    const busy = $derived(load.kind === "reading" || load.kind === "converting" || load.kind === "generating")

    $effect(() => () => {
        run++
        ctrl?.abort()
    })

    /* URL の ?draft= から MCP 下書きを自動展開する */
    $effect(() => {
        if (draftParamHandled || typeof window === "undefined") return
        const params = new URLSearchParams(window.location.search)
        const raw = params.get("draft")
        if (!raw) return
        draftParamHandled = true
        const decoded = decodeDraftPromptParam(raw)
        if (!decoded) return
        mode = "prompt"
        const base = parsePromptToContractSpec(decoded.rawPrompt ?? decoded.title ?? "", {
            issuerName: session.profile.name || undefined,
            counterpartyName: decoded.counterpartyName || undefined,
        })
        const merged: ContractPromptSpec = {
            ...base,
            ...(decoded.title ? { title: decoded.title } : {}),
            ...(decoded.workDescription ? { workDescription: decoded.workDescription } : {}),
            ...(typeof decoded.amountYen === "number" ? { amountYen: decoded.amountYen } : {}),
            ...(decoded.taxMode ? { taxMode: decoded.taxMode } : {}),
            ...(decoded.paymentMethod ? { paymentMethod: decoded.paymentMethod } : {}),
            ...(decoded.deliveryDue ? { deliveryDue: decoded.deliveryDue } : {}),
            ...(decoded.paymentDue ? { paymentDue: decoded.paymentDue } : {}),
        }
        promptInput = merged.rawPrompt || merged.workDescription
        syncSpecToInputs(merged)
        void generateFromSpec(merged)
    })

    function syncSpecToInputs(spec: ContractPromptSpec) {
        activeSpec = spec
        workInput = spec.workDescription
        amountInput = spec.amountYen > 0 ? String(spec.amountYen) : ""
        taxMode = spec.taxMode
        paymentMethodInput = spec.paymentMethod
        deliveryDueInput = spec.deliveryDue
        paymentDueInput = spec.paymentDue
    }

    function defaultSignatureFields(locale: Locale): DraftField[] {
        const ja = locale === Locale.Ja
        return [
            {
                id: "auto-issuer-sig",
                type: FieldType.Signature,
                assignee: Party.Issuer,
                page: 1,
                rect: { xPct: 9.4, yPct: 84.5, widthPct: 37, heightPct: 6.8 },
                required: true,
                label: ja ? "甲の署名" : "Client signature",
                fontSize_qq: 0,
            },
            {
                id: "auto-counterparty-sig",
                type: FieldType.Signature,
                assignee: Party.Counterparty,
                page: 1,
                rect: { xPct: 53.6, yPct: 84.5, widthPct: 37, heightPct: 6.8 },
                required: true,
                label: ja ? "乙の署名" : "Contractor signature",
                fontSize_qq: 0,
            },
        ]
    }

    const previewInput = $derived.by(() => {
        const key = session.key
        if (!pdf || !key) return null
        return previewRenderInput(
            draftPreviewContract(pdf, { title: draft.title || pdf.fileName, issuerPub33: key.pub33, locale: newContract.docLocale }),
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

    async function generateFromPrompt() {
        const text = promptInput.trim()
        if (!text) {
            load = { kind: "error", message: (t) => t.newContract.upload.prompt.emptyError }
            return
        }
        const current = newContractStore.getState().draft
        const spec = parsePromptToContractSpec(text, {
            issuerName: current.issuerName || session.profile.name || undefined,
            counterpartyName: current.counterpartyName || undefined,
        })
        syncSpecToInputs(spec)
        await generateFromSpec(spec)
    }

    async function regenerateFromEdits() {
        if (!activeSpec) return
        const parsedAmount = Number(amountInput.replace(/[^\d]/g, ""))
        const current = newContractStore.getState().draft
        const updated: ContractPromptSpec = {
            ...activeSpec,
            title: current.title.trim() || activeSpec.title,
            workDescription: workInput.trim() || activeSpec.workDescription,
            amountYen: Number.isFinite(parsedAmount) ? parsedAmount : 0,
            taxMode,
            paymentMethod: paymentMethodInput.trim() || activeSpec.paymentMethod,
            deliveryDue: deliveryDueInput.trim() || activeSpec.deliveryDue,
            paymentDue: paymentDueInput.trim() || activeSpec.paymentDue,
            issuerName: current.issuerName || session.profile.name || activeSpec.issuerName,
            counterpartyName: current.counterpartyName || activeSpec.counterpartyName,
        }
        activeSpec = updated
        await generateFromSpec(updated)
    }

    async function generateFromSpec(spec: ContractPromptSpec) {
        const mine = ++run
        ctrl?.abort()
        const c = new AbortController()
        ctrl = c
        load = { kind: "generating" }
        try {
            const [{ renderPromptContractPdf, extractPdf }, font] = await Promise.all([
                import("@printhash/pdf"),
                getBundledFont(),
            ])
            if (mine !== run || c.signal.aborted) return
            const bytes = await renderPromptContractPdf(spec, font)
            if (mine !== run || c.signal.aborted) return
            const fileName = `${spec.title}.pdf`
            const result = await extractPdf(bytes, {
                font,
                fileName,
                signal: c.signal,
            })
            if (mine !== run || c.signal.aborted) return
            const next: DraftPdf = {
                bytes,
                fileName,
                pages: result.pages,
                text: result.text,
                graphics: result.graphics,
                source: result.source,
                quality: result.quality,
            }
            clearDone()
            updateDraft((d) => ({
                ...d,
                pdf: next,
                title: spec.title,
                issuerName: d.issuerName || session.profile.name || "",
                locale: spec.locale,
                qualityAck: result.quality.warnings.length === 0,
                fields: d.fields.length > 0 ? d.fields : defaultSignatureFields(spec.locale),
                fills: d.fields.length > 0 ? d.fills : {},
            }))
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
        if (current.fields.length > 0 || Object.keys(current.fills).length > 0) {
            replaceTarget = file
            return
        }
        void convert(file)
    }

    async function convert(file: File) {
        replaceTarget = null
        activeSpec = null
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
    <div class="max-w-xs">
        <Segmented
            bind:value={mode}
            label={u.title}
            size="sm"
            options={[
                { value: "prompt", label: pr.tabPrompt },
                { value: "upload", label: pr.tabUpload },
            ]}
        />
    </div>

    {#if replaceTarget}
        <Notice tone="warn" icon={TriangleAlert}>
            {u.replaceConfirm}
            <span class="mt-2 flex gap-2">
                <Button size="sm" onclick={() => replaceTarget && convert(replaceTarget)}>{i18n.t.common.continue}</Button>
                <Button size="sm" variant="ghost" onclick={() => (replaceTarget = null)}>{i18n.t.common.cancel}</Button>
            </span>
        </Notice>
    {/if}

    {#if mode === "prompt"}
        <section class="{cardClass} space-y-4 p-5">
            <Field label={pr.inputLabel} for="prompt-contract-input">
                <textarea
                    id="prompt-contract-input"
                    rows="3"
                    bind:value={promptInput}
                    placeholder={pr.placeholder}
                    class="{inputClass} h-auto py-2.5 leading-relaxed"
                ></textarea>
            </Field>
            <div class="flex flex-wrap items-center justify-between gap-2">
                <button
                    type="button"
                    class={textActionClass}
                    onclick={() => {
                        promptInput = pr.sampleText
                    }}
                >
                    <Sparkles class="size-3.5" />{pr.sampleLabel}
                </button>
                <Button disabled={busy} onclick={() => void generateFromPrompt()}>
                    {#if load.kind === "generating"}
                        <LoaderCircle class="size-4 animate-spin" />{pr.generating}
                    {:else}
                        <Sparkles class="size-4" />{pr.generate}
                    {/if}
                </Button>
            </div>
        </section>

        {#if activeSpec && pdf}
            <section class="{cardClass} space-y-4 p-5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h2 class="text-[14px] font-semibold">{pr.summaryTitle}</h2>
                    <Button variant="secondary" size="sm" disabled={busy} onclick={() => void regenerateFromEdits()}>
                        {pr.regenerate}
                    </Button>
                </div>
                <div class="grid gap-3 sm:grid-cols-2">
                    <Field label={pr.workLabel} for="spec-work">
                        <input id="spec-work" class={inputClass} bind:value={workInput} />
                    </Field>
                    <Field label={pr.amountLabel} for="spec-amount">
                        <input id="spec-amount" inputmode="numeric" class={inputClass} bind:value={amountInput} />
                    </Field>
                    <Field label={pr.taxLabel} for="spec-tax">
                        <select id="spec-tax" class={inputClass} bind:value={taxMode}>
                            <option value="tax_included">{pr.taxIncluded}</option>
                            <option value="tax_excluded">{pr.taxExcluded}</option>
                            <option value="withholding">{pr.withholding}</option>
                        </select>
                    </Field>
                    <Field label={pr.paymentMethodLabel} for="spec-method">
                        <input id="spec-method" class={inputClass} bind:value={paymentMethodInput} />
                    </Field>
                    <Field label={pr.deliveryDueLabel} for="spec-delivery">
                        <input id="spec-delivery" class={inputClass} bind:value={deliveryDueInput} />
                    </Field>
                    <Field label={pr.paymentDueLabel} for="spec-paydue">
                        <input id="spec-paydue" class={inputClass} bind:value={paymentDueInput} />
                    </Field>
                </div>
            </section>
        {/if}
    {/if}

    {#if busy && load.kind !== "generating"}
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
            {#if mode === "upload"}
                {@render dropZone()}
            {/if}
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
