<script lang="ts">
    /*
     * 署名と印影を描くパッド。線は 0〜1 に正規化した座標の列で持ち、本物ではこれをベクタとして記録する。
     * 紙の上に書く感覚に合わせて、パッドの地は紙の色に固定する。
     */
    import Eraser from "@lucide/svelte/icons/eraser"
    import Undo2 from "@lucide/svelte/icons/undo-2"
    import { i18n } from "#lib/i18n.svelte.js"
    import { textActionClass } from "#lib/components/ui/styles.js"

    type Stroke = [number, number][]

    let {
        strokes = $bindable<Stroke[]>([]),
        kind = "signature",
        error,
    }: { strokes?: Stroke[]; kind?: "signature" | "stamp"; error?: string | null } = $props()

    const sp = $derived(i18n.t.signaturePad)
    const hintId = $props.id()
    let canvas = $state<HTMLCanvasElement>()
    let drawing: Stroke | null = null
    let cursor = $state<[number, number]>([0.5, 0.5])
    let penDown = $state(false)
    let focused = $state(false)

    /* パッドは紙と同じく常に白いので、テーマに左右されない紙の墨の色を読む */
    function inkColor() {
        if (!canvas) return "black"
        return getComputedStyle(canvas).getPropertyValue("--sheet-ink").trim() || "black"
    }

    function redraw() {
        if (!canvas) return
        const ratio = window.devicePixelRatio || 1
        const { clientWidth: w, clientHeight: h } = canvas
        if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio)
        if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio)
        const ctx = canvas.getContext("2d")
        if (!ctx) return
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
        ctx.clearRect(0, 0, w, h)
        ctx.strokeStyle = inkColor()
        ctx.lineWidth = kind === "stamp" ? 3 : 2.4
        ctx.lineCap = "round"
        ctx.lineJoin = "round"
        for (const stroke of [...strokes, ...(drawing ? [drawing] : [])]) {
            const first = stroke[0]
            if (!first) continue
            ctx.beginPath()
            ctx.moveTo(first[0] * w, first[1] * h)
            if (stroke.length === 1) ctx.lineTo(first[0] * w + 0.1, first[1] * h)
            for (const [x, y] of stroke.slice(1)) ctx.lineTo(x * w, y * h)
            ctx.stroke()
        }
    }

    $effect(() => {
        // 線と色が変わったら描き直す。大きさが変わったときも描き直す
        void strokes.length
        redraw()
        if (!canvas) return
        const observer = new ResizeObserver(() => redraw())
        observer.observe(canvas)
        return () => observer.disconnect()
    })

    function point(event: PointerEvent): [number, number] {
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
        return [
            Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
            Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
        ]
    }

    function down(event: PointerEvent) {
        if (event.button !== 0) return
        ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
        drawing = [point(event)]
        redraw()
    }
    function move(event: PointerEvent) {
        if (!drawing) return
        drawing.push(point(event))
        redraw()
    }
    function up() {
        if (!drawing) return
        strokes = [...strokes, drawing]
        drawing = null
    }

    /* キーボードではペン先を矢印キーで動かし、Space か Enter で線の描き始めと終わりを切り替える */
    function onkeydown(event: KeyboardEvent) {
        const step = event.shiftKey ? 0.08 : 0.02
        const delta: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
        }
        const d = delta[event.key]
        if (d) {
            event.preventDefault()
            cursor = [Math.min(1, Math.max(0, cursor[0] + d[0])), Math.min(1, Math.max(0, cursor[1] + d[1]))]
            if (penDown && drawing) {
                drawing.push([...cursor])
                redraw()
            }
            return
        }
        if (event.key === " " || event.key === "Enter") {
            event.preventDefault()
            if (penDown) {
                penDown = false
                up()
            } else {
                penDown = true
                drawing = [[...cursor]]
                redraw()
            }
        }
    }

    function clear() {
        strokes = []
        drawing = null
        penDown = false
    }
    function undo() {
        strokes = strokes.slice(0, -1)
    }
</script>

<div class="space-y-2">
    <!-- paper-sheet の変数を借りて、ダークモードでも紙の白と墨で描く -->
    <div
        class="paper-sheet relative overflow-hidden rounded-md border bg-sheet {error ? 'border-danger' : 'border-rule-strong'} {kind ===
        'stamp'
            ? 'mx-auto aspect-square max-w-[200px]'
            : 'aspect-[3/1]'}"
    >
        <!-- 書く場所の目安になる下線。紙の罫と同じ色にする -->
        {#if kind === "signature"}
            <span class="pointer-events-none absolute right-[6%] bottom-[24%] left-[6%] h-px bg-sheet-rule"></span>
        {:else}
            <span class="pointer-events-none absolute inset-[10%] rounded-full border border-dashed border-sheet-rule"></span>
        {/if}
        {#if strokes.length === 0 && !penDown}
            <span class="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center text-[12.5px] text-sheet-ink/40">
                {kind === "stamp" ? sp.stampHint : sp.hint}
            </span>
        {/if}
        <!-- canvas には操作の役割を付けられないので、外側の要素をキーボードで操作できる描画パッドにする -->
        <canvas bind:this={canvas} class="pointer-events-none absolute inset-0 size-full" aria-hidden="true"></canvas>
        <!-- role="application" は矢印キーを自前で扱うための役割で、操作できる要素として扱う -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
            class="absolute inset-0 touch-none cursor-crosshair"
            tabindex="0"
            role="application"
            aria-label={sp.label}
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
        {#if focused}
            <span
                class="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 {penDown
                    ? 'border-shu bg-shu'
                    : 'border-sheet-ink'}"
                style:left="{cursor[0] * 100}%"
                style:top="{cursor[1] * 100}%"
            ></span>
        {/if}
    </div>
    <p id={hintId} class="sr-only">{sp.keyboardHint}</p>
    <div class="flex flex-wrap items-center gap-1">
        <button type="button" class={textActionClass} onclick={undo} disabled={strokes.length === 0}>
            <Undo2 class="size-3.5" />{sp.undo}
        </button>
        <button type="button" class={textActionClass} onclick={clear} disabled={strokes.length === 0}>
            <Eraser class="size-3.5" />{sp.clear}
        </button>
        <span class="ml-auto font-mono text-[11.5px] text-ink-3">{sp.strokes(strokes.length)}</span>
    </div>
    {#if error}<p class="text-[12.5px] text-danger" role="alert">{error}</p>{/if}
</div>
