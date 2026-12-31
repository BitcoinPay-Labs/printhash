<script lang="ts">
    /*
     * 1 つの契約アドレスの画面（SPEC §8.3、§6）。段を見せながら読み込み（フォントは Tx1 の取得と並べて取る）、
     * 索引の localTx1 と localTx2 を使って判定し、自動で判定し直す（NOT_FOUND は 5 秒ごとに 60 秒、
     * PENDING、EXPIRED、SUBMITTED と Tx2 が 2 承認未満の終わった状態は、タブが見えている間 30 秒ごと）。
     * 判定と応答は、この画面とそれを始めたセッションに縛る。外れたりログアウトしたりしたら、索引に書かず、新しく判定しない。
     * 復号した表示のあとの失敗（UNAVAILABLE）では表示と応答の欄を残し、間隔を広げながら判定し直す
     */
    import { ResponseType, type StatusReport } from "@printhash/bsc"
    import { untrack } from "svelte"
    import ChainRecord from "#lib/components/contract/ChainRecord.svelte"
    import ConfirmDialog from "#lib/components/contract/ConfirmDialog.svelte"
    import DocumentPanel from "#lib/components/contract/DocumentPanel.svelte"
    import DownloadsCard from "#lib/components/contract/DownloadsCard.svelte"
    import FailureView from "#lib/components/contract/FailureView.svelte"
    import LoadingView from "#lib/components/contract/LoadingView.svelte"
    import OriginalCheck from "#lib/components/contract/OriginalCheck.svelte"
    import PartiesCard from "#lib/components/contract/PartiesCard.svelte"
    import RelatedDocsCard from "#lib/components/contract/RelatedDocsCard.svelte"
    import ResponsePanel from "#lib/components/contract/ResponsePanel.svelte"
    import StatusCard from "#lib/components/contract/StatusCard.svelte"
    import CopyButton from "#lib/components/ui/CopyButton.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { pageTitleClass } from "#lib/components/ui/styles.js"
    import {
        applyRunResult,
        exhaustedFailure,
        INITIAL_RUN_VIEW,
        nextRefreshDelayMs,
        renderKey,
        type RunView,
    } from "#lib/c/logic.js"
    import {
        buildAndSendResponse,
        canResendSameBytes,
        endResponse,
        markerStillOpenAfterRerun,
        needsStatusRerun,
        noticeAfterSendError,
        type RespondOutcome,
        resendResponse,
        tryBeginResponse,
    } from "#lib/c/respond-flow.js"
    import { type LoadStage, runStatus, StagedReader } from "#lib/c/status-run.js"
    import { contractChainReader, crossCheckFn, relayClient } from "#lib/chain-clients.js"
    import { NETWORK } from "#lib/config.js"
    import { findMyEntry, recordContractPaid, recordStatus } from "#lib/contract-index.js"
    import { prefetchBundledFont } from "#lib/contract-render.js"
    import { renderInputFromStatus } from "#lib/contract/render-input.js"
    import { chainErrorText, contractActions } from "#lib/contract/status.js"
    import type { ContractNotice, DialogKind } from "#lib/contract/ui-types.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { type StoredLocalTx, toLocalTx } from "#lib/local-index.js"
    import { NowSec } from "#lib/now.svelte.js"
    import { relay } from "#lib/relay.svelte.js"
    import { reportRelayError, setWocFallback } from "#lib/relay-status.js"
    import { RenderedContract } from "#lib/rendered.svelte.js"
    import { captureSession, holdSession, isSessionCurrent } from "#lib/session.js"
    import { session as sessionState } from "#lib/session.svelte.js"
    import { SessionBoundReader } from "#lib/session-bound.js"
    import { TextFit } from "#lib/text-fit.svelte.js"
    import type { Fill, PreparedResponse } from "@printhash/bsc"

    let { id }: { id: string } = $props()

    /* 手元に残した Tx1 がこれより新しければ「送ったばかり」とみなし、NOT_FOUND を反映待ちと見せる */
    const RECENT_SEND_SECONDS = 600

    const t = $derived(i18n.t)
    const c = $derived(i18n.t.contractPage)
    const now = new NowSec(10_000)
    const textFit = new TextFit()
    /* この画面が属するセッション。別の鍵では RequireKey が作り直す */
    const session = captureSession()

    let runView = $state.raw<RunView>(INITIAL_RUN_VIEW)
    const report = $derived(runView.report)
    let stage = $state<LoadStage>("fetch")
    let refreshing = $state(false)
    let checkedAtMs = $state<number | null>(null)
    let notFoundExhausted = $state(false)
    let recentlySent = $state(false)
    let view = $state.raw<{ key: string; input: ReturnType<typeof renderInputFromStatus> } | null>(null)
    let fills = $state.raw<ReadonlyMap<number, Fill>>(new Map())
    let dialog = $state<DialogKind | null>(null)
    let responding = $state<{ type: ResponseType; stage: "check" | "submit" | "refresh" } | null>(null)
    let notice = $state.raw<ContractNotice | null>(null)
    let resendable = $state.raw<{ prepared: PreparedResponse; type: ResponseType } | null>(null)
    let paidAt = $state<string | null>(null)

    const rendered = new RenderedContract(() => view?.input ?? null)

    let seq = 0
    let alive = true
    /* この画面から送った応答。索引に書けなくても使う */
    let sessionTx2: StoredLocalTx | null = null

    const live = () => alive && isSessionCurrent(session)

    async function run(opts: { localTx2?: StoredLocalTx } = {}): Promise<StatusReport | null> {
        const key = sessionState.key
        if (!live() || key === null) return null
        const mySeq = ++seq
        const current = () => live() && mySeq === seq
        const first = runView.report === null
        if (first) stage = "fetch"
        else refreshing = true
        prefetchBundledFont()
        const entry = await findMyEntry(id).catch(() => null)
        if (!current()) return null
        if (entry?.paidAt) paidAt = entry.paidAt
        // 帯は、この判定で WoC が実際に答えたときだけ出す
        const reader = contractChainReader(() => {
            if (current()) setWocFallback(true)
        })
        const localTx2 = opts.localTx2 ?? entry?.localTx2 ?? sessionTx2 ?? undefined
        const r = await runStatus({
            id,
            priv: key.priv,
            reader: new SessionBoundReader(reader, session),
            network: NETWORK,
            crossCheck: crossCheckFn(),
            localTx1: toLocalTx(entry?.localTx1),
            localTx2: toLocalTx(localTx2),
            onStage: (s) => {
                if (first && current()) stage = s
            },
        })
        if (!current()) return null
        if (!reader.fallbackUsed) setWocFallback(false)
        const next = applyRunResult(runView, r, Date.now())
        runView = next
        refreshing = false
        recentlySent =
            entry?.localTx1 !== undefined && Math.floor(Date.now() / 1000) - entry.localTx1.submittedAt < RECENT_SEND_SECONDS
        if (next.failure === null) {
            // 判定し直しの失敗では、確かめた時刻と PDF を前のままにする
            checkedAtMs = Date.now()
            if (r.status !== "NOT_FOUND") notFoundExhausted = false
            const k = renderKey(r)
            if (k === null) view = null
            else if (view?.key !== k) {
                const input = renderInputFromStatus(r)
                view = input === null ? null : { key: k, input }
            }
        }
        await recordStatus(r, { session }).catch(() => undefined)
        return r
    }

    $effect(() => {
        alive = true
        untrack(() => void run())
        return () => {
            alive = false
            seq += 1
            setWocFallback(false)
        }
    })

    function actionsFor(r: StatusReport, nowSec: number) {
        return contractActions({
            status: r.status,
            role: r.role,
            now: nowSec,
            ...(r.contract ? { expiresAt: r.contract.doc.meta.expiresAt } : {}),
            tx2Confirmations: r.tx2?.confirmations ?? null,
            ...(r.expiryBasis !== undefined ? { expiryBasis: r.expiryBasis } : {}),
            docDecrypted: r.contract !== undefined,
        })
    }

    const actions = $derived(report === null ? null : actionsFor(report, now.current))
    const autoRefresh = $derived(actions?.autoRefresh ?? false)

    /* タブが見えている間だけ判定し直す。応答の途中はしない。続けて失敗したら間隔を広げる */
    $effect(() => {
        const rv = runView
        const shown = rv.report
        if (shown === null || responding !== null) return
        const delay = nextRefreshDelayMs({
            status: shown.status,
            autoRefresh,
            notFoundSinceMs: rv.notFoundSinceMs,
            nowMs: Date.now(),
            failures: rv.failures,
        })
        if (delay === null) {
            if (shown.status === "NOT_FOUND") notFoundExhausted = true
            return
        }
        let due = false
        const timer = setTimeout(() => {
            if (document.visibilityState === "visible") void run()
            else due = true
        }, delay)
        const onVisible = () => {
            if (due && document.visibilityState === "visible") {
                due = false
                void run()
            }
        }
        document.addEventListener("visibilitychange", onVisible)
        return () => {
            clearTimeout(timer)
            document.removeEventListener("visibilitychange", onVisible)
        }
    })

    function retry() {
        runView = { ...runView, notFoundSinceMs: null }
        notFoundExhausted = false
        void run()
    }

    function sendErrorText(conflict: boolean, base: string): string {
        return conflict ? c.notices.conflict : `${c.notices.failed} ${base}`
    }

    /* release でログアウトの保留を解く。結果を記録したあと、時間のかかる判定し直しの前に呼ぶ */
    async function handleOutcome(out: RespondOutcome, type: ResponseType, before: StatusReport, release: () => void) {
        if (out.kind === "sent") {
            sessionTx2 = out.submitted.local
            // 判定し直しが失敗しても失わないよう、役割が分かっている今の結果と一緒に localTx2 を残す
            await recordStatus(before, { session, localTx2: out.submitted.local }).catch(() => undefined)
            release()
            if (!live()) return
            resendable = null
            fills = new Map()
            responding = { type, stage: "refresh" }
            await run({ localTx2: out.submitted.local })
            notice = { kind: "sent", type }
            return
        }
        release()
        if (!live()) return
        if (out.kind === "not-built") {
            if (needsStatusRerun(out.error)) {
                responding = { type, stage: "refresh" }
                await run()
            }
            const extra =
                out.error.code === "UNAVAILABLE" && out.error.chainError
                    ? ` ${chainErrorText(t, out.error.chainError)}`
                    : ""
            notice = {
                kind: "text",
                tone: out.error.code === "ALREADY_SPENT" ? "warn" : "danger",
                text: `${t.respondErrors[out.error.code]}${extra}`,
            }
            return
        }
        reportRelayError(out.error)
        responding = { type, stage: "refresh" }
        const rerun = await run()
        if (!live()) return
        const after = noticeAfterSendError(out.error, rerun?.status ?? null)
        const stillOpen = markerStillOpenAfterRerun(rerun?.status ?? null)
        resendable = canResendSameBytes(out.action) && stillOpen ? { prepared: out.prepared, type } : null
        notice = {
            kind: "text",
            tone: after === "CONFLICT" ? "warn" : "danger",
            text: sendErrorText(out.error.code === "CONFLICT", chainErrorText(t, out.error)),
            mayStillApply: after === "MAY_STILL_APPLY",
        }
    }

    const typeOf = { accept: ResponseType.Accept, decline: ResponseType.Decline, cancel: ResponseType.Cancel } as const

    async function respondNow(kind: DialogKind, reason: string) {
        const r = runView.report
        const key = sessionState.key
        if (r === null || r.id === null || key === null) return
        const type = typeOf[kind]
        const nowSec = Math.floor(Date.now() / 1000)
        const acts = actionsFor(r, nowSec)
        const allowed = type === ResponseType.Accept ? acts.accept : type === ResponseType.Decline ? acts.decline : acts.cancel
        if (!allowed) {
            dialog = null
            notice = { kind: "text", tone: "warn", text: c.notices.closedNow }
            return
        }
        if (!tryBeginResponse()) {
            dialog = null
            notice = { kind: "text", tone: "warn", text: c.notices.busy }
            return
        }
        notice = null
        responding = { type, stage: "check" }
        // POST が終わるまでログアウトを待たせる。localTx2 はこのセッションのもの
        const release = holdSession("send-response")
        try {
            const out = await buildAndSendResponse({
                relay: relayClient(),
                reader: new StagedReader(new SessionBoundReader(contractChainReader(), session), r.id),
                priv: key.priv,
                report: r,
                type,
                fills: [...fills.values()],
                reason: reason.trim(),
                signedAt: nowSec,
                onStage: (s) => (responding = { type, stage: s }),
            })
            await handleOutcome(out, type, r, release)
        } finally {
            release()
            endResponse()
            responding = null
            dialog = null
        }
    }

    async function resend() {
        const r = runView.report
        if (resendable === null || r === null) return
        if (!tryBeginResponse()) {
            notice = { kind: "text", tone: "warn", text: c.notices.busy }
            return
        }
        const { prepared, type } = resendable
        notice = null
        responding = { type, stage: "submit" }
        const release = holdSession("send-response")
        try {
            const out = await resendResponse(relayClient(), prepared, (s) => (responding = { type, stage: s }))
            await handleOutcome(out, type, r, release)
        } finally {
            release()
            endResponse()
            responding = null
        }
    }

    const failedAfterNotFound = $derived(exhaustedFailure(runView, notFoundExhausted))
    const link = $derived(`${window.location.origin}/c#${id}`)
    const stepIndex = { check: 0, submit: 1, refresh: 2 } as const
</script>

<svelte:head>
    <title>{report?.contract?.doc.meta.title ?? c.loadingTitle} · PrintHash</title>
</svelte:head>

{#if report === null || actions === null}
    <LoadingView txid={id} {stage} />
{:else if failedAfterNotFound !== null}
    <FailureView report={failedAfterNotFound} txid={id} busy={refreshing} onretry={retry} />
{:else if report.status === "NOT_FOUND" && !notFoundExhausted && recentlySent}
    <LoadingView txid={id} stage="fetch" propagating />
{:else if report.status === "BAD_ID" || report.status === "UNAVAILABLE" || report.status === "NOT_FOUND" || report.status === "NOT_A_PARTY" || report.contract === undefined}
    <FailureView {report} txid={id} busy={refreshing} retrying={report.status === "NOT_FOUND" && !notFoundExhausted} onretry={retry} />
{:else}
    {@const contract = report.contract}
    {@const meta = contract.doc.meta}
    {@const counterpartyFills = report.response?.fills ?? [...fills.values()]}
    <div class="container-page pt-8 pb-24 lg:pt-12">
        <header>
            <h1 class="{pageTitleClass} mt-2 break-words">{meta.title}</h1>
            <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span class="text-[12px] text-ink-3">{c.address}</span>
                <HashStrip value={id} class="min-w-0 text-[12px] text-ink-2" />
            </div>
            <div class="-ml-2 flex flex-wrap gap-1">
                <CopyButton value={id} label={c.copyAddress} />
                <CopyButton value={link} label={c.copyLink} />
            </div>
        </header>

        <div class="mt-8 flex flex-col gap-5">
            <StatusCard
                {report}
                refreshFailed={runView.failure !== null}
                updating={refreshing}
                {checkedAtMs}
                onrefresh={() => void run()}
            />
            <DocumentPanel
                doc={contract.doc}
                {counterpartyFills}
                input={view?.input ?? null}
                {rendered}
                showSignTarget={actions.accept}
            />
            <ResponsePanel
                fields={contract.doc.fields}
                role={report.role}
                expiresAt={meta.expiresAt}
                {actions}
                nowSec={now.current}
                bind:fills
                fits={textFit.fits}
                fitError={textFit.error}
                {notice}
                writesEnabled={relay.writesEnabled}
                canResend={resendable !== null}
                busy={responding !== null}
                onopen={(kind) => (dialog = kind)}
                onresend={() => void resend()}
            />
            <PartiesCard {meta} role={report.role} />
            <RelatedDocsCard
                {report}
                {contract}
                {paidAt}
                onmarkpaid={async (date) => {
                    paidAt = date
                    await recordContractPaid(id, date, session).catch(() => undefined)
                }}
            />
            <ChainRecord {report} {contract} txid={id} />
            <DownloadsCard {report} {actions} input={view?.input ?? null} screenPdf={rendered.pdf} />
            <OriginalCheck source={contract.doc.source} />
        </div>
    </div>

    <ConfirmDialog
        kind={dialog}
        sending={responding !== null}
        step={responding ? stepIndex[responding.stage] : 0}
        onclose={() => {
            if (responding === null) dialog = null
        }}
        onsend={(reason) => dialog && void respondNow(dialog, reason)}
    />
{/if}
