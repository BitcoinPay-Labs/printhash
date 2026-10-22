<script lang="ts">
    /*
     * PDF のページを紙として縦に並べる。見えてきたページから pdfjs で描き、幅や画素密度が変わったら描き直す。
     * ダークモードでも紙は白いまま見せる。署名対象の見た目を変えないため
     */
    import type { Snippet } from "svelte"
    import { DEFAULT_PDFJS_ASSETS, configurePdfjsWorker, loadPdfjs } from "@printhash/pdf"
    import { i18n } from "#lib/i18n.svelte.js"

    type PdfDoc = Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>["getDocument"]>["promise"]>

    let {
        bytes,
        overlay,
        onplace,
        onerror,
        only,
        class: className = "",
    }: {
        bytes: Uint8Array
        /* このページだけを見せる（1 始まり） */
        only?: number
        /* ページに重ねるもの。位置はページに対する % で置く */
        overlay?: Snippet<[number]>
        /* ページを押した位置（%、左上が原点）。欄の配置に使う */
        onplace?: (page: number, xPct: number, yPct: number) => void
        onerror?: () => void
        class?: string
    } = $props()

    let doc = $state.raw<PdfDoc | null>(null)
    let sizes = $state.raw<{ w: number; h: number }[]>([])
    let failed = $state(false)

    $effect(() => {
        const data = bytes
        let cancelled = false
        let task: { promise: Promise<PdfDoc>; destroy(): Promise<void> } | null = null
        doc = null
        sizes = []
        failed = false
        void (async () => {
            try {
                const lib = await loadPdfjs()
                if (cancelled) return
                configurePdfjsWorker(lib)
                task = lib.getDocument({
                    data: data.slice(),
                    cMapUrl: DEFAULT_PDFJS_ASSETS.cMapUrl,
                    cMapPacked: true,
                    standardFontDataUrl: DEFAULT_PDFJS_ASSETS.standardFontDataUrl,
                    wasmUrl: DEFAULT_PDFJS_ASSETS.wasmUrl,
                    enableXfa: false,
                })
                const loaded = await task.promise
                if (cancelled) return
                const out: { w: number; h: number }[] = []
                for (let i = 1; i <= loaded.numPages; i++) {
                    const v = (await loaded.getPage(i)).getViewport({ scale: 1 })
                    if (cancelled) return
                    out.push({ w: v.width, h: v.height })
                }
                sizes = out
                doc = loaded
            } catch {
                if (cancelled) return
                failed = true
                onerror?.()
            }
        })()
        return () => {
            cancelled = true
            if (task !== null) void task.destroy().catch(() => undefined)
        }
    })

    /* ページの描画。見えてから描き、大きさが変わったら描き直す */
    function page(canvas: HTMLCanvasElement, index: number) {
        let lastWidth = -1
        let lastDpr = -1
        let visible = false
        let current: { cancel(): void; promise: Promise<void> } | null = null
        const wrap = canvas.parentElement as HTMLElement
        const render = async () => {
            if (!doc || !visible) return
            const width = wrap.clientWidth
            const dpr = window.devicePixelRatio || 1
            if (!width || (width === lastWidth && dpr === lastDpr)) return
            lastWidth = width
            lastDpr = dpr
            current?.cancel()
            try {
                const p = await doc.getPage(index)
                const base = p.getViewport({ scale: 1 })
                const vp = p.getViewport({ scale: (width / base.width) * dpr })
                canvas.width = Math.max(1, Math.round(vp.width))
                canvas.height = Math.max(1, Math.round(vp.height))
                const ctx = canvas.getContext("2d")
                if (!ctx) return
                const task = p.render({ canvas, canvasContext: ctx, viewport: vp })
                current = task
                await task.promise
            } catch {
                // 描き直しで取り消した描画は捨てる
            }
        }
        const io = new IntersectionObserver(
            (entries) => {
                visible = entries.some((e) => e.isIntersecting)
                void render()
            },
            { rootMargin: "400px 0px" },
        )
        const ro = new ResizeObserver(() => void render())
        io.observe(wrap)
        ro.observe(wrap)
        return {
            destroy() {
                io.disconnect()
                ro.disconnect()
                current?.cancel()
            },
        }
    }

    function place(event: MouseEvent, index: number) {
        if (!onplace) return
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
        onplace(index, ((event.clientX - rect.left) / rect.width) * 100, ((event.clientY - rect.top) / rect.height) * 100)
    }
</script>

{#if failed}
    <p class="grid min-h-[200px] place-items-center rounded-lg border border-dashed border-rule-strong text-[13px] text-ink">
        {i18n.t.pdf.loadFailed}
    </p>
{:else if doc === null}
    <p class="grid min-h-[320px] place-items-center rounded-lg border border-dashed border-rule-strong text-[13px] text-ink-3" role="status">
        {i18n.t.pdf.loading}
    </p>
{:else}
    <ol class="space-y-6 {className}">
        {#each sizes as size, i (i)}
            <li class="space-y-2" hidden={only !== undefined && only !== i + 1}>
                <!-- 欄の配置はキーボードでも「中央に追加」ボタンから行える -->
                <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                <div
                    class="paper-sheet relative w-full overflow-hidden rounded-[3px] bg-white shadow-paper {onplace
                        ? 'cursor-crosshair'
                        : ''}"
                    style:aspect-ratio="{size.w} / {size.h}"
                    onclick={(event) => place(event, i + 1)}
                >
                    <canvas use:page={i + 1} class="pointer-events-none absolute inset-0 size-full" aria-label={i18n.t.pdf.canvasLabel(i + 1)}
                    ></canvas>
                    {#if overlay}{@render overlay(i + 1)}{/if}
                </div>
                {#if only === undefined}
                    <p class="text-center font-mono text-[11.5px] text-ink-3">{i18n.t.pdf.page(i + 1, sizes.length)}</p>
                {/if}
            </li>
        {/each}
    </ol>
{/if}
