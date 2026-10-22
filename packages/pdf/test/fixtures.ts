// Programmatic Japanese test PDFs built with @cantoo/pdf-lib (Node tests only).

import fontkit from "@cantoo/fontkit"
import {
    beginText,
    degrees,
    endText,
    type PDFDict,
    PDFDocument,
    type PDFFont,
    PDFName,
    type PDFRef,
    PDFString,
    rgb,
    StandardFonts,
    setFontAndSize,
    setTextMatrix,
    showText,
} from "@cantoo/pdf-lib"

import { bundledFontBytes, makePng } from "./helpers"

export interface MainFixture {
    readonly bytes: Uint8Array
    /** Width (pt) of strings at the sizes used, measured with the embedding font. */
    readonly widths: Readonly<Record<string, number>>
}

/** Positions used by {@link buildMainPdf} (pt, user space). */
export const MAIN = {
    page1: { w: 600, h: 800 },
    title: { text: "契約書", x: 72, y: 700, size: 24 },
    article: { text: "第1条（目的）", x: 72, y: 650, size: 12 },
    partA: { text: "本契約は", x: 72, y: 620, size: 10.5 },
    partB: { text: "甲乙間の取引に関する", y: 620, size: 10.5 },
    farWord: { text: "署名欄", x: 400, y: 620, size: 10.5 },
    offPage: { text: "はみ出し", x: 590, y: 100, size: 12 },
    tiny: { text: "極小", x: 72, y: 100, size: 3 },
    line: { x1: 72, y1: 580, x2: 528, y2: 580, thickness: 1 },
    strokedRect: { x: 72, y: 400, w: 200, h: 100, border: 2 },
    filledRect: { x: 300, y: 400, w: 100, h: 50 },
    whiteRect: { x: 300, y: 300, w: 50, h: 50 },
    image: { x: 450, y: 450, w: 50, h: 50 },
    bold: { text: "Bold Heading", x: 72, y: 250, size: 12 },
    plain: { text: "Plain words", x: 300, y: 250, size: 12 },
    page2: { w: 600, h: 400, text: "回転ページ", x: 100, y: 200, size: 14 },
    page3: {
        media: { w: 600, h: 800 },
        crop: { x: 50, y: 100, w: 400, h: 500 },
        text: "クロップ",
        x: 100,
        y: 200,
        size: 12,
    },
    page4: {
        w: 500,
        h: 500,
        angled: { text: "斜めの文字", x: 100, y: 100, size: 12 },
        vertical: { text: "縦書き", x: 400, y: 450, size: 12 },
    },
    page5: {
        w: 500,
        h: 700,
        textField: { name: "name", value: "山田太郎", x: 100, y: 600, w: 200, h: 24, fontSize: 10 },
        checked: { name: "agree", x: 100, y: 500, w: 20, h: 20 },
        unchecked: { name: "other", x: 200, y: 500, w: 20, h: 20 },
    },
} as const

/**
 * Builds the multi-page fixture:
 * 1. horizontal text (24 / 12 / 10.5 / 3 pt), mergeable pieces, an off-page run,
 *    a line, stroked / filled / white rectangles, a circle and an image;
 * 2. a /Rotate 90 page; 3. a page with an offset CropBox; 4. 45° and vertical
 *    (Identity-V) text; 5. an AcroForm text field and check boxes; 6. empty page.
 */
export async function buildMainPdf(): Promise<MainFixture> {
    const pdf = await PDFDocument.create()
    pdf.registerFontkit(fontkit)
    const jp = await pdf.embedFont(bundledFontBytes(), { subset: true })
    const widths: Record<string, number> = {}
    const measure = (font: PDFFont, text: string, size: number) => {
        const w = font.widthOfTextAtSize(text, size)
        widths[`${text}@${size}`] = w
        return w
    }

    // Page 1
    const p1 = pdf.addPage([MAIN.page1.w, MAIN.page1.h])
    for (const t of [MAIN.title, MAIN.article, MAIN.partA]) {
        measure(jp, t.text, t.size)
        p1.drawText(t.text, { x: t.x, y: t.y, size: t.size, font: jp })
    }
    // Drawn right after partA, starting exactly where partA ends: must merge.
    const partAWidth = widths[`${MAIN.partA.text}@${MAIN.partA.size}`] as number
    measure(jp, MAIN.partB.text, MAIN.partB.size)
    p1.drawText(MAIN.partB.text, { x: MAIN.partA.x + partAWidth, y: MAIN.partB.y, size: MAIN.partB.size, font: jp })
    // Same line, far away: must not merge.
    for (const t of [MAIN.farWord, MAIN.offPage, MAIN.tiny]) {
        measure(jp, t.text, t.size)
        p1.drawText(t.text, { x: t.x, y: t.y, size: t.size, font: jp })
    }
    p1.drawLine({
        start: { x: MAIN.line.x1, y: MAIN.line.y1 },
        end: { x: MAIN.line.x2, y: MAIN.line.y2 },
        thickness: MAIN.line.thickness,
        color: rgb(0, 0, 0),
    })
    const sr = MAIN.strokedRect
    p1.drawRectangle({ x: sr.x, y: sr.y, width: sr.w, height: sr.h, borderColor: rgb(0, 0, 0), borderWidth: sr.border })
    const fr = MAIN.filledRect
    p1.drawRectangle({ x: fr.x, y: fr.y, width: fr.w, height: fr.h, color: rgb(0.5, 0.5, 0.5) })
    const wr = MAIN.whiteRect
    p1.drawRectangle({ x: wr.x, y: wr.y, width: wr.w, height: wr.h, color: rgb(1, 1, 1) })
    p1.drawCircle({ x: 450, y: 200, size: 20, borderColor: rgb(0, 0, 0), borderWidth: 1 })
    const helvBold = await pdf.embedFont(StandardFonts.HelveticaBold)
    const helv = await pdf.embedFont(StandardFonts.Helvetica)
    p1.drawText(MAIN.bold.text, { x: MAIN.bold.x, y: MAIN.bold.y, size: MAIN.bold.size, font: helvBold })
    p1.drawText(MAIN.plain.text, { x: MAIN.plain.x, y: MAIN.plain.y, size: MAIN.plain.size, font: helv })
    const png = await pdf.embedPng(makePng(4, 4))
    p1.drawImage(png, { x: MAIN.image.x, y: MAIN.image.y, width: MAIN.image.w, height: MAIN.image.h })

    // Page 2: /Rotate 90
    const p2 = pdf.addPage([MAIN.page2.w, MAIN.page2.h])
    p2.setRotation(degrees(90))
    measure(jp, MAIN.page2.text, MAIN.page2.size)
    p2.drawText(MAIN.page2.text, { x: MAIN.page2.x, y: MAIN.page2.y, size: MAIN.page2.size, font: jp })
    p2.drawLine({ start: { x: 50, y: 50 }, end: { x: 150, y: 50 }, thickness: 1, color: rgb(0, 0, 0) })

    // Page 3: offset CropBox
    const p3 = pdf.addPage([MAIN.page3.media.w, MAIN.page3.media.h])
    p3.setCropBox(MAIN.page3.crop.x, MAIN.page3.crop.y, MAIN.page3.crop.w, MAIN.page3.crop.h)
    measure(jp, MAIN.page3.text, MAIN.page3.size)
    p3.drawText(MAIN.page3.text, { x: MAIN.page3.x, y: MAIN.page3.y, size: MAIN.page3.size, font: jp })

    // Page 4: 45° text and vertical (Identity-V) text
    const p4 = pdf.addPage([MAIN.page4.w, MAIN.page4.h])
    const a = MAIN.page4.angled
    measure(jp, a.text, a.size)
    p4.drawText(a.text, { x: a.x, y: a.y, size: a.size, font: jp, rotate: degrees(45) })
    const jpV = await pdf.embedFont(bundledFontBytes(), { subset: true, customName: "TestVertical" })
    const v = MAIN.page4.vertical
    const hex = jpV.encodeText(v.text)
    await jpV.embed()
    const type0 = pdf.context.lookup(jpV.ref) as PDFDict
    type0.set(PDFName.of("Encoding"), PDFName.of("Identity-V"))
    const key = p4.node.newFontDictionary("FV", jpV.ref)
    p4.pushOperators(
        beginText(),
        setFontAndSize(key, v.size),
        setTextMatrix(1, 0, 0, 1, v.x, v.y),
        showText(hex),
        endText(),
    )

    // Page 5: AcroForm
    const p5 = pdf.addPage([MAIN.page5.w, MAIN.page5.h])
    const form = pdf.getForm()
    const tf = MAIN.page5.textField
    const field = form.createTextField(tf.name)
    field.setText(tf.value)
    field.addToPage(p5, { x: tf.x, y: tf.y, width: tf.w, height: tf.h, font: jp, borderWidth: 0 })
    field.setFontSize(tf.fontSize)
    field.updateAppearances(jp)
    measure(jp, tf.value, tf.fontSize)
    const c1 = form.createCheckBox(MAIN.page5.checked.name)
    c1.addToPage(p5, {
        x: MAIN.page5.checked.x,
        y: MAIN.page5.checked.y,
        width: MAIN.page5.checked.w,
        height: MAIN.page5.checked.h,
        borderWidth: 0,
    })
    c1.check()
    const c2 = form.createCheckBox(MAIN.page5.unchecked.name)
    c2.addToPage(p5, {
        x: MAIN.page5.unchecked.x,
        y: MAIN.page5.unchecked.y,
        width: MAIN.page5.unchecked.w,
        height: MAIN.page5.unchecked.h,
        borderWidth: 0,
    })

    // Page 6: empty
    pdf.addPage([300, 300])

    const bytes = await pdf.save({ updateFieldAppearances: false })
    return { bytes, widths }
}

/** A PDF with an image only (no text) — quality error E1. */
export async function buildImageOnlyPdf(): Promise<Uint8Array> {
    const pdf = await PDFDocument.create()
    const png = await pdf.embedPng(makePng(2, 2))
    const page = pdf.addPage([200, 200])
    page.drawImage(png, { x: 10, y: 10, width: 100, height: 100 })
    return pdf.save()
}

// ---------------------------------------------------------------------------
// Raw-content PDFs (hand-written content streams)
// ---------------------------------------------------------------------------

export interface RawFormSpec {
    readonly content: string
    readonly bbox: readonly [number, number, number, number]
    readonly matrix?: readonly [number, number, number, number, number, number]
    /** Nested forms, by resource name. */
    readonly forms?: Readonly<Record<string, RawFormSpec>>
}

export interface RawPageSpec {
    readonly w: number
    readonly h: number
    /** Content stream; /F1 = Helvetica, /FV = bundled font with Identity-V (see `vertical`). */
    readonly content: string
    readonly rotate?: number
    readonly forms?: Readonly<Record<string, RawFormSpec>>
    /** /Properties entries for `/OC /<name> BDC`: OCG named <name>, initially on or off. */
    readonly ocgs?: Readonly<Record<string, boolean>>
    /** Text to encode with the Identity-V font; `<VHEX>` in `content` is replaced by its hex string. */
    readonly vertical?: string
}

/** Builds a PDF whose pages have exactly the given content streams. */
export async function buildRawPdf(pages: ReadonlyArray<RawPageSpec>): Promise<Uint8Array> {
    const pdf = await PDFDocument.create()
    pdf.registerFontkit(fontkit)
    const helv = await pdf.embedFont(StandardFonts.Helvetica)
    const ctx = pdf.context
    const allOcgs: PDFRef[] = []
    const offOcgs: PDFRef[] = []
    const formRef = (spec: RawFormSpec): PDFRef => {
        const xobjects: Record<string, PDFRef> = {}
        for (const [name, f] of Object.entries(spec.forms ?? {})) xobjects[name] = formRef(f)
        const dict: Record<string, unknown> = {
            Type: "XObject",
            Subtype: "Form",
            BBox: [...spec.bbox],
            Resources: { Font: { F1: helv.ref }, XObject: xobjects },
        }
        if (spec.matrix) dict.Matrix = [...spec.matrix]
        return ctx.register(ctx.stream(spec.content, dict as never))
    }
    for (const spec of pages) {
        const page = pdf.addPage([spec.w, spec.h])
        if (spec.rotate) page.setRotation(degrees(spec.rotate))
        let content = spec.content
        const fonts: Record<string, PDFRef> = { F1: helv.ref }
        if (spec.vertical !== undefined) {
            const jpV = await pdf.embedFont(bundledFontBytes(), {
                subset: true,
                customName: `RawVertical${allOcgs.length}`,
            })
            const hex = jpV.encodeText(spec.vertical)
            await jpV.embed()
            ;(ctx.lookup(jpV.ref) as PDFDict).set(PDFName.of("Encoding"), PDFName.of("Identity-V"))
            fonts.FV = jpV.ref
            content = content.replace("<VHEX>", hex.toString())
        }
        const xobjects: Record<string, PDFRef> = {}
        for (const [name, f] of Object.entries(spec.forms ?? {})) xobjects[name] = formRef(f)
        const properties: Record<string, PDFRef> = {}
        for (const [name, on] of Object.entries(spec.ocgs ?? {})) {
            const ref = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of(name) }))
            properties[name] = ref
            allOcgs.push(ref)
            if (!on) offOcgs.push(ref)
        }
        page.node.set(
            PDFName.of("Resources"),
            ctx.obj({ Font: fonts, XObject: xobjects, Properties: properties } as never),
        )
        page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(content)))
    }
    if (allOcgs.length > 0) {
        pdf.catalog.set(
            PDFName.of("OCProperties"),
            ctx.obj({ OCGs: allOcgs, D: { Order: allOcgs, OFF: offOcgs } } as never),
        )
    }
    return pdf.save({ useObjectStreams: false })
}

/** A form that draws `lines` short horizontal lines, wrapped `levels` times in forms that each draw the level below `fanout` times. */
export function nestedLineForms(levels: number, fanout: number, lines: number): RawFormSpec {
    let leafContent = "0 G 1 w\n"
    for (let i = 0; i < lines; i += 1) leafContent += `${10 + i} 10 m ${10 + i} 20 l S\n`
    let form: RawFormSpec = { content: leafContent, bbox: [0, 0, 600, 800] }
    for (let l = 0; l < levels; l += 1) {
        let c = ""
        for (let i = 0; i < fanout; i += 1) c += "q 1 0 0 1 0.5 0.5 cm /X Do Q\n"
        form = { content: c, bbox: [0, 0, 600, 800], forms: { X: form } }
    }
    return form
}
