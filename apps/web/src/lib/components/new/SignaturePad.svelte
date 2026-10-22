<script lang="ts">
    /*
     * 署名と印を描くパッド（SPEC §8.4）。欄と同じ縦横比にし、点は欄の中の q（左下が原点、上が +y）で記録する。
     * 線はベクタのまま持ち、大きさが変わるたびに描き直す。画像にはしない。
     * 紙の上に書く感覚に合わせて、パッドの地は紙の色に固定する
     */
    import Eraser from "@lucide/svelte/icons/eraser"
    import Undo2 from "@lucide/svelte/icons/undo-2"
    import type { Stroke } from "@printhash/bsc"
    import { untrack } from "svelte"
    import { textActionClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { cssToFieldQ, fieldQToCss, keyboardPenStep, type Point, StrokeRecorder } from "#lib/strokes.js"

    let {
        fieldW_q,
        fieldH_q,
        strokes = $bindable<ReadonlyArray<Stroke>>([]),
        ink = "signature",
        label,
        error,
        disabled = false,
        maxHeight = 220,
    }: {
        fieldW_q: number
        fieldH_q: number
        strokes?: ReadonlyArray<Stroke>
        ink?: "signature" | "stamp"
        label?: string
        error?: string | null
        disabled?: boolean
        maxHeight?: number
    } = $props()

    /* PDF の線の太さ 1.2 pt = 12 q と、署名と印の色（§9.2） */
    const LINE_WIDTH_Q = 12
    const INK = { signature: "#000000", stamp: "#D7261E" } as const

    const sp = $derived(i18n.t.signaturePad)
    const hintId = $props.id()
    let canvas = $state<HTMLCanvasElement>()
    let box = $state<HTMLDivElement>()
    let recorder = untrack(() => new StrokeRecorder(fieldW_q, fieldH_q, strokes))
    let emitted: ReadonlyArray<Stroke> = untrack(() => strokes)
    let limit = $state(false)
    let penDown = $state(false)
    let focused = $state(false)
    let cursor = $state<Point>(untrack(() => [Math.round(fieldW_q * 0.1), Math.round(fieldH_q * 0.5)]))
    let pointerId = $state<number | null>(null)

    const aspect = $derived(fieldW_q / fieldH_q)

    /* 欄が変わったときと、外から記入値を差し替えたときに作り直す */
    $effect(() => {
        if (recorder.fieldW_q !== fieldW_q || recorder.fieldH_q !== fieldH_q || strokes !== emitted) {
            recorder = new StrokeRecorder(fieldW_q, fieldH_q, strokes)
            emitted = strokes
            limit = false
            redraw()
        }
    })

    function emit() {
        emitted = recorder.strokes()
        strokes = emitted
        limit = recorder.limitReached
    }

    function redraw() {
        if (!canvas || !box) return
        const w = box.clientWidth
        const h = box.clientHeight
        if (w <= 0 || h <= 0) return
        const dpr = window.devicePixelRatio || 1
        if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr)
        if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr)
        const ctx = canvas.getContext("2d")
        if (!ctx) return
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, w, h)
        ctx.strokeStyle = INK[ink]
        ctx.fillStyle = INK[ink]
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        const lw = (LINE_WIDTH_Q * w) / fieldW_q
        ctx.lineWidth = lw
        for (const stroke of recorder.allForDrawing()) {
            const pts = stroke.map(([x, y]) => fieldQToCss(x, y, w, h, fieldW_q))
            const first = pts[0]
            if (!first) continue
            if (pts.every((p) => p[0] === first[0] && p[1] === first[1])) {
                ctx.beginPath()
                ctx.arc(first[0], first[1], lw / 2, 0, Math.PI * 2)
                ctx.fill()
                continue
            }
            ctx.beginPath()
            ctx.moveTo(first[0], first[1])
            for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1])
            ctx.stroke()
        }
    }

    $effect(() => {
        void ink
        redraw()
        if (!box) return
        const observer = new ResizeObserver(() => redraw())
        observer.observe(box)
        return () => observer.disconnect()
    })

    function toQ(event: PointerEvent): Point {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
        return cssToFieldQ(
            event.clientX - rect.left,
            event.clientY - rect.top,
            rect.width,
            rect.height,
            fieldW_q,
            fieldH_q,
        )
    }

    function down(event: PointerEvent) {
        if (disabled || event.button !== 0 || pointerId !== null) return
        try {
            ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
        } catch {
            // 捕まえられないポインターでも、要素の中での線は記録する
        }
        pointerId = event.pointerId
        if (recorder.begin(toQ(event)) === "limit") limit = true
        redraw()
    }

    function move(event: PointerEvent) {
        if (event.pointerId !== pointerId) return
        if (recorder.extend(toQ(event)) === "limit") {
            pointerId = null
            emit()
        }
        redraw()
    }

    function up(event: PointerEvent) {
        if (event.pointerId !== pointerId) return
        pointerId = null
        recorder.end()
        emit()
        redraw()
    }

    /* キーボードではペン先を矢印キーで動かし、Space か Enter で線の描き始めと終わりを切り替える */
    function onkeydown(event: KeyboardEvent) {
        if (disabled) return
        const next = keyboardPenStep(cursor, event.key, event.shiftKey, fieldW_q, fieldH_q)
        if (next) {
            event.preventDefault()
            cursor = next
            if (penDown && recorder.extend(next) === "limit") {
                penDown = false
                emit()
            }
            redraw()
            return
        }
        if (event.key === " " || event.key === "Enter") {
            event.preventDefault()
            if (penDown) {
                penDown = false
                recorder.end()
                emit()
            } else if (recorder.begin(cursor) === "ok") {
                penDown = true
            } else {
                limit = true
            }
            redraw()
        }
    }

    function clear() {
        penDown = false
        recorder.clear()
        emit()
        redraw()
    }

    function undo() {
        penDown = false
        recorder.undo()
        emit()
        redraw()
    }

    const cursorCss = $derived.by(() => {
        if (!box) return null
        return fieldQToCss(cursor[0], cursor[1], box.clientWidth, box.clientHeight, fieldW_q)
    })
</script>

<div class="space-y-2">
    {#if label}<p class="text-[13px] font-medium text-ink">{label}</p>{/if}
    <!-- paper-sheet の変数を借りて、ダークモードでも紙の白と墨で描く -->
    <div
        bind:this={box}
        class="paper-sheet relative mx-auto overflow-hidden rounded-md border bg-sheet {error || limit
            ? 'border-danger'
            : 'border-rule-strong'} {disabled ? 'opacity-50' : ''}"
        style:aspect-ratio="{fieldW_q} / {fieldH_q}"
        style:width="min(100%, {maxHeight * aspect}px)"
    >
        <!-- 書く場所の目安になる下線。紙の罫と同じ色にする -->
        <span class="pointer-events-none absolute right-[6%] bottom-[24%] left-[6%] h-px bg-sheet-rule"></span>
        {#if strokes.length === 0 && !penDown && pointerId === null}
            <span
                class="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-[12.5px] text-sheet-ink/40"
            >
                {ink === "stamp" ? sp.stampHint : sp.hint}
            </span>
        {/if}
        <canvas bind:this={canvas} class="pointer-events-none absolute inset-0 size-full" aria-hidden="true"></canvas>
        <!-- role="application" は矢印キーを自前で扱うための役割で、操作できる要素として扱う -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
            class="absolute inset-0 touch-none {disabled ? '' : 'cursor-crosshair'}"
            tabindex={disabled ? -1 : 0}
            role="application"
            aria-label={label ?? sp.label}
            aria-roledescription={sp.roleDescription}
            aria-describedby={hintId}
            onpointerdown={down}
            onpointermove={move}
            onpointerup={up}
            onpointercancel={up}
            {onkeydown}
            onfocus={() => (focused = true)}
            onblur={() => (focused = false)}
        ></div>
        {#if focused && cursorCss}
            <span
                class="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 {penDown
                    ? 'border-accent bg-accent'
                    : 'border-sheet-ink'}"
                style:left="{cursorCss[0]}px"
                style:top="{cursorCss[1]}px"
            ></span>
        {/if}
    </div>
    <p id={hintId} class="sr-only">{sp.keyboardHint}</p>
    <div class="flex flex-wrap items-center gap-1">
        <button type="button" class={textActionClass} onclick={undo} disabled={disabled || strokes.length === 0}>
            <Undo2 class="size-3.5" />{sp.undo}
        </button>
        <button type="button" class={textActionClass} onclick={clear} disabled={disabled || strokes.length === 0}>
            <Eraser class="size-3.5" />{sp.clear}
        </button>
        <span class="ml-auto font-mono text-[11.5px] text-ink-3">{sp.strokes(strokes.length)}</span>
    </div>
    {#if limit}
        <p class="text-[12.5px] text-ink" role="alert">{sp.tooComplex}</p>
    {:else if error}
        <p class="text-[12.5px] text-ink" role="alert">{error}</p>
    {/if}
</div>
