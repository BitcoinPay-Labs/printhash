// 動いているリレーに HTTP で通すスモーク。@printhash/bsc の流れだけを使う（ブラウザなし）。besign の packages/bsc/scripts/smoke.ts の移植
// NETWORK=mock（既定）か NETWORK=test（BSV testnet、資金のあるリレーが要る）
// 実行: pnpm --filter @printhash/relay smoke（RELAY_URL の既定は http://127.0.0.1:8787）
// reserve → createContract → POST /v1/contracts → 相手から PENDING → ACCEPT → POST /v1/responses → EXECUTED
// （未承認の間は端末の時刻、採掘後はブロックの時刻で判定）→ .bsc の往復

import { webcrypto } from "node:crypto"
import {
    createContract,
    determineStatus,
    makeBscFromStatus,
    openBsc,
    privateKeyFromBytes,
    publicKeyOf,
    RelayClient,
    ResponseType,
    respond,
    respondContextFromStatus,
    type StatusReport,
    submitContract,
    submitResponse,
    WocClient,
} from "@printhash/bsc"
import { counterpartyFills, sampleDraft } from "../test/sample-doc"

const BASE = process.env.RELAY_URL ?? "http://127.0.0.1:8787"
const NETWORK = (process.env.NETWORK ?? "mock") as "mock" | "test"
if (NETWORK !== "mock" && NETWORK !== "test") throw new Error("NETWORK must be mock or test")
const woc = NETWORK === "test" ? new WocClient() : null
const crossCheck = woc ? (h: string) => woc.crossCheckHeader(h) : null
// testnet のブロックは約 10 分（それ以上のこともある）、モックは数秒
const MINE_POLLS = NETWORK === "test" ? 240 : 60
const MINE_POLL_MS = NETWORK === "test" ? 30_000 : 1000
const log = (...a: unknown[]) => console.log("[smoke]", ...a)
function fail(msg: string): never {
    console.error("[smoke] FAIL:", msg)
    process.exit(1)
}

function randPriv() {
    for (;;) {
        const p = privateKeyFromBytes(webcrypto.getRandomValues(new Uint8Array(32)))
        if (p) return p
    }
}

const issuerPriv = randPriv()
const counterpartyPriv = randPriv()
const relay = new RelayClient({ baseUrl: BASE })
const nowSec = () => Math.floor(Date.now() / 1000)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function summary(r: StatusReport): string {
    return `${r.status} role=${r.role} provisional=${r.provisional} expiryBasis=${r.expiryBasis ?? "-"} tx1conf=${r.tx1?.confirmations ?? "-"} tx2conf=${r.tx2?.confirmations ?? "-"} inc2=${r.tx2?.inclusion ?? "-"} warnings=[${r.warnings.map((w) => w.code).join(",")}]`
}

async function main() {
    const h = await relay.health()
    if (!h.ok) fail(`health: ${h.error.code} ${h.error.message}`)
    if (h.value.network !== NETWORK) fail(`expected ${NETWORK} network, got ${h.value.network}`)
    log(
        "health",
        JSON.stringify({ network: h.value.network, balanceSat: h.value.balanceSat, feeSatPerKb: h.value.feeSatPerKb }),
    )

    // 発行者: reserve → createContract → POST /v1/contracts
    const res = await relay.reserve()
    if (!res.ok) fail(`reserve: ${res.error.code} ${res.error.message}`)
    log("reserved", `${res.value.reservationId.slice(0, 8)}…`, `relay expiresAt-now=${res.value.expiresAt - nowSec()}s`)
    const draft = sampleDraft(publicKeyOf(issuerPriv), publicKeyOf(counterpartyPriv), nowSec())
    const created = await createContract({ issuerPriv, doc: draft, reservation: res.value })
    if (!created.ok) fail(`createContract: ${created.error.code} ${created.error.message}`)
    log("created Tx1", `payload ${created.value.payloadBytes} B`)
    const sub = await submitContract(relay, created.value)
    if (!sub.ok) fail(`POST /v1/contracts: ${sub.error.code} ${sub.error.message}`)
    const txid1 = sub.value.txid
    log("POST /v1/contracts ok, contract address", txid1)

    const issuerView = await determineStatus({
        id: txid1,
        priv: issuerPriv,
        chain: relay,
        network: NETWORK,
        crossCheck,
        localTx1: sub.value.local,
    })
    log("issuer status", summary(issuerView))
    if (issuerView.status !== "PENDING") fail("issuer should see PENDING")
    const cpView = await determineStatus({
        id: txid1,
        priv: counterpartyPriv,
        chain: relay,
        network: NETWORK,
        crossCheck,
    })
    log("counterparty status", summary(cpView))
    if (cpView.status !== "PENDING") fail("counterparty should see PENDING")

    // 相手: ACCEPT → POST /v1/responses
    const ctx = respondContextFromStatus(cpView)
    if (ctx === null) fail("no respond context")
    const prepared = await respond({
        priv: counterpartyPriv,
        ...ctx,
        type: ResponseType.Accept,
        signedAt: nowSec(),
        fills: counterpartyFills,
        chain: relay,
    })
    if (!prepared.ok) fail(`respond: ${prepared.error.code} ${prepared.error.message}`)
    const sent = await submitResponse(relay, prepared.value)
    if (!sent.ok) fail(`POST /v1/responses: ${sent.error.code} ${sent.error.message}`)
    log("POST /v1/responses ok, txid2", sent.value.txid)

    // 同じマーカーへの 2 回目の ACCEPT は断られる（CONFLICT / ALREADY_SPENT）
    const again = await respond({
        priv: counterpartyPriv,
        ...ctx,
        type: ResponseType.Accept,
        signedAt: nowSec(),
        fills: counterpartyFills,
        chain: relay,
    })
    if (again.ok || again.error.code !== "ALREADY_SPENT")
        fail(`second respond should be ALREADY_SPENT, got ${again.ok ? "ok" : again.error.code}`)
    log("second ACCEPT refused:", again.error.code)

    const early = await determineStatus({
        id: txid1,
        priv: counterpartyPriv,
        chain: relay,
        network: NETWORK,
        crossCheck,
        localTx2: sent.value.local,
    })
    log("counterparty status after ACCEPT", summary(early))
    if (early.status !== "EXECUTED") fail("expected EXECUTED after ACCEPT")

    // ブロックを待つ: 検証したブロック時刻で EXECUTED を判定する
    let mined: StatusReport | null = null
    for (let i = 0; i < MINE_POLLS; i++) {
        await sleep(MINE_POLL_MS)
        if (NETWORK === "test") log(`  waiting for a testnet block… (${i + 1}/${MINE_POLLS})`)
        const r = await determineStatus({ id: txid1, priv: issuerPriv, chain: relay, network: NETWORK, crossCheck })
        if (process.env.SMOKE_VERBOSE) log(`  poll ${i}:`, summary(r))
        if ((r.tx2?.confirmations ?? 0) >= 1 && r.expiryBasis === "block") {
            mined = r
            break
        }
    }
    if (mined === null) fail("Tx2 was not mined / block-time verified in time")
    log("issuer status after a block", summary(mined))
    if (mined.status !== "EXECUTED") fail("expected EXECUTED (block basis)")
    const wantInclusion = NETWORK === "mock" ? ["MOCK"] : ["CONFIRMED_2SRC", "RELAY_ONLY"]
    if (!wantInclusion.includes(String(mined.tx2?.inclusion))) fail(`unexpected inclusion ${mined.tx2?.inclusion}`)
    log("contract address", txid1, "response tx", sent.value.txid)

    // .bsc の往復（チェーンと照合）
    const bsc = makeBscFromStatus(mined)
    if (!bsc.ok) fail(`makeBsc: ${bsc.error.message}`)
    const opened = await openBsc({
        bytes: bsc.value,
        priv: counterpartyPriv,
        chain: relay,
        network: NETWORK,
        crossCheck,
    })
    if (!opened.ok) fail(`openBsc: ${opened.error.code}`)
    log(".bsc", `${bsc.value.length} B`, "chainCheck", opened.value.chainCheck, "status", opened.value.status.status)
    if (!opened.value.onChainConfirmed || opened.value.status.status !== "EXECUTED")
        fail(".bsc should be confirmed EXECUTED")

    log("OK")
}

main().catch((e) => fail(e instanceof Error ? (e.stack ?? e.message) : String(e)))
