<script lang="ts">
    /*
     * トップ。上は BI の大見出しと黄金比のグリッド、下は beautifului のように番号付きの節で、契約の 3 段階を実物の部品で見せる。
     * 文言は stop-describing-ui に従い、機能の説明を書かない。知らないと取り返しがつかないことだけを、アイコン付きの 1 行で残す
     */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import FileText from "@lucide/svelte/icons/file-text"
    import FlaskConical from "@lucide/svelte/icons/flask-conical"
    import KeyRound from "@lucide/svelte/icons/key-round"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import PixelLoader from "#lib/components/ui/PixelLoader.svelte"
    import Segmented from "#lib/components/ui/Segmented.svelte"
    import Showcase from "#lib/components/ui/Showcase.svelte"
    import StepTrace from "#lib/components/ui/StepTrace.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import { contracts, sampleDocument, sampleFields } from "#lib/mock/data.js"

    const h = $derived(i18n.t.home)
    const ja = $derived(i18n.locale === "ja")
    const txid = contracts[1]?.txid ?? ""

    /* 01 準備。切り替えで欄の配置と記入の進み具合を見せる */
    type Prepare = "upload" | "fields" | "sign"
    let prepare = $state<Prepare>("fields")
    const prepareFields = $derived(
        prepare === "upload"
            ? []
            : sampleFields.map((f) => ({
                  ...f,
                  page: 1,
                  filled: prepare === "sign" && f.assignee === "issuer",
                  value: f.kind === "date" ? "2026-10-16" : undefined,
              })),
    )

    /* 02 記録。送信の 3 段階 */
    type Record = "reserve" | "sign" | "submit"
    let record = $state<Record>("sign")
    const recordLabel = $derived(i18n.t.newContract.review.sending[record].replace(/…$/, ""))

    /* 03 応答 */
    type Answer = "ask" | "accepted" | "declined"
    let answer = $state<Answer>("ask")
</script>

<svelte:head><title>PrintHash.</title></svelte:head>

<section class="phi-grid relative">
    <div class="mx-auto flex min-h-[52vh] max-w-5xl sm:min-h-[72vh] flex-col justify-end px-4 pt-24 pb-14 sm:px-8">
        <p class="font-mono text-[11px] text-ink-3">{h.badge}</p>
        <h1
            class="mt-5 max-w-[14em] text-[30px] leading-[1.12] font-medium tracking-[-0.035em] [word-break:auto-phrase] sm:text-[56px] lg:text-[68px]"
        >
            {h.title}
        </h1>
        <div class="mt-10 flex flex-wrap gap-2">
            <Button href="/new" size="lg">{i18n.t.newContract.upload.choose}<ArrowRight class="size-4" /></Button>
            <Button href="/dashboard" variant="secondary" size="lg">{h.ctaDashboard}</Button>
        </div>
    </div>
</section>

<div class="mx-auto max-w-[680px] px-4 sm:px-8">
    <ul class="dash-rule space-y-2.5 border-y py-8 text-[13px]">
        <li class="flex items-start gap-2.5"><FlaskConical class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{h.honesty[0]?.title}</li>
        <li class="flex items-start gap-2.5">
            <KeyRound class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{ja
                ? "秘密鍵をなくすと、誰も復元できません"
                : "A lost private key cannot be recovered by anyone"}
        </li>
        <li class="flex items-start gap-2.5">
            <FileText class="mt-[3px] size-3.5 shrink-0 text-ink-3" />{ja
                ? "PDF 内の画像・ロゴ・印影は署名の対象に含まれません"
                : "Images, logos and stamps in the PDF are not signed"}
        </li>
    </ul>

    <Showcase index={1} title={h.how[0]?.title.replace(/^\d+\.\s*/, "") ?? ""} caption={ja ? "PDF・相手・欄・署名" : "PDF · counterparty · fields · signature"}>
        <div class="w-full max-w-[240px]">
            <PaperSheet page={1} title={prepare === "upload" ? undefined : sampleDocument.title} fields={prepareFields} />
        </div>
        {#snippet footer()}
            <Segmented
                size="sm"
                label={h.how[0]?.title ?? ""}
                bind:value={prepare}
                options={[
                    { value: "upload", label: i18n.t.newContract.steps.upload },
                    { value: "fields", label: i18n.t.newContract.steps.fields },
                    { value: "sign", label: i18n.t.newContract.steps.sign },
                ]}
            />
        {/snippet}
    </Showcase>

    <Showcase index={2} title={h.how[1]?.title.replace(/^\d+\.\s*/, "") ?? ""} caption="BSV testnet">
        <div class="flex w-full max-w-[360px] flex-col items-center gap-8">
            {#key record}<PixelLoader label={recordLabel} />{/key}
            <div class="w-full rounded-md bg-raised px-3 py-2.5 shadow-1">
                <p class="font-mono text-[10.5px] text-ink-3">txid</p>
                <HashStrip value={txid} class="mt-1 text-[11px]" />
            </div>
        </div>
        {#snippet footer()}
            <Segmented
                size="sm"
                label={h.how[1]?.title ?? ""}
                bind:value={record}
                options={[
                    { value: "reserve", label: ja ? "予約" : "Reserve" },
                    { value: "sign", label: ja ? "署名" : "Sign" },
                    { value: "submit", label: ja ? "送信" : "Send" },
                ]}
            />
        {/snippet}
    </Showcase>

    <Showcase index={3} title={h.how[2]?.title.replace(/^\d+\.\s*/, "") ?? ""} caption={ja ? "同意・辞退" : "Accept · decline"}>
        <div class="w-full max-w-[360px]">
            {#if answer === "ask"}
                <div class="rounded-lg bg-raised p-4 shadow-1">
                    <p class="text-[13px] font-semibold">{i18n.t.contractPage.confirm.acceptTitle}</p>
                    <p class="mt-1 text-[12.5px] text-ink-3">{sampleDocument.title}</p>
                    <div class="mt-5 flex items-center justify-between">
                        <span class="font-mono text-[11px] text-ink-3">1 / 1</span>
                        <div class="flex gap-1.5">
                            <Button variant="ghost" size="sm" onclick={() => (answer = "declined")}
                                >{i18n.t.contractPage.actions.decline}</Button
                            >
                            <Button size="sm" onclick={() => (answer = "accepted")}>{i18n.t.contractPage.actions.accept}</Button>
                        </div>
                    </div>
                </div>
            {:else}
                <StepTrace
                    title={answer === "accepted" ? i18n.t.status.labels.EXECUTED : i18n.t.status.labels.DECLINED}
                    steps={[
                        { label: i18n.t.pdf.stages.verify, state: "done" },
                        { label: i18n.t.contractPage.responseType[answer === "accepted" ? "accept" : "decline"], state: "done" },
                        { label: i18n.t.contractPage.tx2, state: "done", meta: "2 conf" },
                    ]}
                />
            {/if}
        </div>
        {#snippet footer()}
            <Segmented
                size="sm"
                label={h.how[2]?.title ?? ""}
                bind:value={answer}
                options={[
                    { value: "ask", label: ja ? "確認" : "Ask" },
                    { value: "accepted", label: i18n.t.contractPage.responseType.accept },
                    { value: "declined", label: i18n.t.contractPage.responseType.decline },
                ]}
            />
        {/snippet}
    </Showcase>

    <div class="flex justify-center py-20">
        <Button href="/new" size="lg">{i18n.t.newContract.upload.choose}<ArrowRight class="size-4" /></Button>
    </div>
</div>
