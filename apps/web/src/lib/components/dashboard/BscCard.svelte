<script lang="ts">
    /*
     * .bsc ファイルを開くカード（SPEC §9.3、§8.1）。確かめはすべてブラウザの中で行い、チェーンと照合できたときだけ確認済みにする。
     * チェーンが確かめた契約で、この鍵に役割があるものだけを一覧に登録する
     */
    import CircleCheck from "@lucide/svelte/icons/circle-check"
    import FileArchive from "@lucide/svelte/icons/file-archive"
    import FileWarning from "@lucide/svelte/icons/file-warning"
    import LoaderCircle from "@lucide/svelte/icons/loader-circle"
    import RotateCw from "@lucide/svelte/icons/rotate-cw"
    import TriangleAlert from "@lucide/svelte/icons/triangle-alert"
    import { type OpenBscErrorCode, type OpenedBsc, openBsc } from "@printhash/bsc"
    import PdfDownloadButton from "#lib/components/contract/PdfDownloadButton.svelte"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Badge from "#lib/components/ui/Badge.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import KeyValue from "#lib/components/ui/KeyValue.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import { buttonClass, cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { crossCheckFn, relayClient } from "#lib/chain-clients.js"
    import { NETWORK } from "#lib/config.js"
    import { type IndexUpdateResult, recordStatus } from "#lib/contract-index.js"
    import { renderInputFromStatus } from "#lib/contract/render-input.js"
    import { roleLabel, statusReasonText } from "#lib/contract/status.js"
    import { shortHash } from "#lib/format.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { captureSession, isSessionCurrent } from "#lib/session.js"
    import { session } from "#lib/session.svelte.js"
    import { SessionBoundReader } from "#lib/session-bound.js"

    let { onrecorded }: { onrecorded: (r: IndexUpdateResult) => void } = $props()

    /* 契約 8 MiB、応答 8 MiB、生の Tx と枠を足した上限 */
    const MAX_BSC_FILE_BYTES = 18 * 1024 * 1024

    type View =
        | { kind: "idle" }
        | { kind: "opening"; fileName: string }
        | { kind: "error"; code: OpenBscErrorCode | "TOO_LARGE" | "READ" }
        | { kind: "opened"; fileName: string; opened: OpenedBsc }

    const d = $derived(i18n.t.dashboard)
    const b = $derived(i18n.t.bsc)
    const id = $props.id()

    let view = $state<View>({ kind: "idle" })
    let lastFile = $state<File | null>(null)

    async function open(file: File) {
        lastFile = file
        // このセッションに縛り、ログアウトしたら何も見せず、記録もしない
        const cap = captureSession()
        const key = session.key
        if (cap === null || key === null) return
        if (file.size > MAX_BSC_FILE_BYTES) {
            view = { kind: "error", code: "TOO_LARGE" }
            return
        }
        view = { kind: "opening", fileName: file.name }
        let bytes: Uint8Array
        try {
            bytes = new Uint8Array(await file.arrayBuffer())
        } catch {
            view = { kind: "error", code: "READ" }
            return
        }
        if (!isSessionCurrent(cap)) return
        const r = await openBsc({
            bytes,
            priv: key.priv,
            chain: new SessionBoundReader(relayClient(), cap),
            network: NETWORK,
            crossCheck: crossCheckFn(),
        })
        if (!isSessionCurrent(cap)) return
        if (!r.ok) {
            view = { kind: "error", code: r.error.code }
            return
        }
        view = { kind: "opened", fileName: file.name, opened: r.value }
        if (r.value.onChainConfirmed && r.value.status.role !== null) {
            const rec = await recordStatus(r.value.status, { session: cap })
            if (isSessionCurrent(cap)) onrecorded(rec)
        }
    }

    function choose(event: Event) {
        const input = event.currentTarget as HTMLInputElement
        const file = input.files?.[0]
        // 同じファイルをもう一度選んでも change が届くように、選択を空に戻しておく
        input.value = ""
        if (file) void open(file)
    }

    function close() {
        lastFile = null
        view = { kind: "idle" }
    }
</script>

<section class="{cardClass} p-5" aria-labelledby="{id}-title" aria-busy={view.kind === "opening"}>
    <h2 id="{id}-title" class="flex items-center gap-2 {sectionTitleClass}">
        <FileArchive class="size-3.5 text-ink-3" />{d.bscTitle}
    </h2>

    {#if view.kind === "opened"}
        {@const opened = view.opened}
        {@const report = opened.status}
        {@const doc = report.contract?.doc ?? opened.file.contract.doc}
        {@const ok = opened.onChainConfirmed}
        {@const input = renderInputFromStatus(report)}
        {@const reason = statusReasonText(i18n.t, report)}
        <div class="mt-4 rounded-md border border-rule">
            <div class="flex items-center justify-between gap-3 border-b border-rule px-4 py-2.5">
                <p class="text-[12.5px] font-medium text-ink-2">{d.bscResultTitle}</p>
                <Badge tone={ok ? "ok" : "warn"} dot>{ok ? b.confirmed : b.notConfirmed}</Badge>
            </div>
            <div class="px-4 py-1">
                <p class="hash truncate pt-3 text-[12.5px] text-ink-3" title={view.fileName}>{view.fileName}</p>
                <dl>
                    <KeyValue label={d.listTitle}>{doc.meta.title}</KeyValue>
                    <KeyValue label={d.status}><StatusBadge status={report.status} /></KeyValue>
                    <KeyValue label={d.role}>{roleLabel(i18n.t, report.role)}</KeyValue>
                    <KeyValue label={d.openLabel}>
                        <a href="/c#{opened.txid1}" class="hash text-[12.5px] underline-offset-2 hover:underline" title={opened.txid1}
                            >{shortHash(opened.txid1)}</a
                        >
                    </KeyValue>
                    <KeyValue label={d.chainCheck}>
                        <span class="inline-flex items-start gap-1.5 text-ink">
                            {#if ok}<CircleCheck class="mt-0.5 size-3.5 shrink-0 text-ok" />{:else}<FileWarning
                                    class="mt-0.5 size-3.5 shrink-0 text-danger"
                                />{/if}
                            {b.chainCheck[opened.chainCheck]}
                        </span>
                    </KeyValue>
                </dl>
            </div>
        </div>
        <div class="mt-3 space-y-3">
            {#if report.status === "UNAVAILABLE"}
                <Notice tone="warn" icon={TriangleAlert}>
                    {b.fileOnlyUndetermined}
                    {#if reason}<span class="mt-1 block">{reason}</span>{/if}
                </Notice>
            {/if}
            <Notice tone="warn" icon={TriangleAlert}>{b.readableWarning}</Notice>
            {#if input}
                <PdfDownloadButton {input} title={doc.meta.title} txid={opened.txid1} />
            {/if}
        </div>
        <div class="mt-3 flex flex-wrap gap-1">
            {#if !ok && lastFile}
                <Button variant="ghost" size="sm" onclick={() => lastFile && open(lastFile)}
                    ><RotateCw class="size-3.5" />{i18n.t.common.retry}</Button
                >
            {/if}
            <Button variant="ghost" size="sm" onclick={close}>{d.bscClose}</Button>
        </div>
    {:else if view.kind === "opening"}
        <p
            class="mt-4 flex items-center gap-2.5 rounded-md border border-dashed border-rule-strong px-4 py-3 text-[13px] text-ink-2"
            role="status"
        >
            <LoaderCircle class="size-4 shrink-0 animate-spin text-note" />
            <span class="min-w-0">
                {d.bscOpening}
                <span class="hash mt-0.5 block truncate text-[12px] text-ink-3">{view.fileName}</span>
            </span>
        </p>
    {:else}
        {#if view.kind === "error"}
            <Notice tone="danger" icon={FileWarning} class="mt-4">
                {view.code === "TOO_LARGE" ? d.bscTooLarge : view.code === "READ" ? b.errors.DECODE : b.errors[view.code]}
            </Notice>
        {/if}
        <label
            class="{buttonClass(
                'secondary',
                'md',
                'mt-4 w-full cursor-pointer',
            )} focus-within:outline-1 focus-within:outline-offset-2 focus-within:outline-[var(--focus)]"
        >
            <input type="file" accept=".bsc,application/octet-stream" class="sr-only" onchange={choose} />
            <FileArchive class="size-4" />{d.bscChoose}
        </label>
    {/if}
</section>
