<script lang="ts">
    /*
     * ブランドの確認用ページ。ロゴ、色、文字、部品を一覧する。現行サイトには無いページで、ブランドを詰める間だけ使う。
     * 色の値は tokens.css から実行時に読むので、トークンを書き換えるとこのページにもそのまま反映される。
     */
    import ArrowRight from "@lucide/svelte/icons/arrow-right"
    import Info from "@lucide/svelte/icons/info"
    import { onMount } from "svelte"
    import Logo from "#lib/components/brand/Logo.svelte"
    import LogoMark from "#lib/components/brand/LogoMark.svelte"
    import PaperSheet from "#lib/components/doc/PaperSheet.svelte"
    import StatusBadge from "#lib/components/doc/StatusBadge.svelte"
    import Button from "#lib/components/ui/Button.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import Notice from "#lib/components/ui/Notice.svelte"
    import PixelLoader from "#lib/components/ui/PixelLoader.svelte"
    import { cardClass, eyebrowClass, inputClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"
    import { contracts, sampleDocument, sampleFields } from "#lib/mock/data.js"
    import { theme } from "#lib/theme.svelte.js"

    const groups = [
        { name: "Brand", tokens: ["beige", "k100", "k55", "k34", "k2"] },
        { name: "Surface and ink", tokens: ["paper", "surface", "raised", "sunken", "ink", "ink-2", "ink-3"] },
        { name: "Status", tokens: ["ok", "danger"] },
    ]

    let values = $state<Record<string, string>>({})

    function readTokens() {
        const style = getComputedStyle(document.documentElement)
        const next: Record<string, string> = {}
        for (const group of groups) for (const token of group.tokens) next[token] = style.getPropertyValue(`--${token}`).trim()
        values = next
    }

    onMount(readTokens)
    $effect(() => {
        // テーマを切り替えたら値を読み直す。属性の付け替えを待ってから読む
        void theme.current
        requestAnimationFrame(readTokens)
    })

    const signed = sampleFields.map((f) => ({ ...f, page: 1, filled: true, value: f.kind === "date" ? "2026-10-16" : "120 Market Street" }))
</script>

<svelte:head><title>Brand — PrintHash</title></svelte:head>

<div class="container-page space-y-20 py-12 sm:py-16">
    <header>
        <p class={eyebrowClass}>v0.1.0</p>
        <h1 class="mt-4 text-[38px] leading-[1.12] font-medium tracking-[-0.035em] sm:text-[56px]">Print the hash.</h1>
        <ul class="mt-8 space-y-2 text-[13px]">
            <li class="flex gap-2.5"><span class="font-mono text-ink-3">01</span>Color, type and spacing from the Philtz BI</li>
            <li class="flex gap-2.5"><span class="font-mono text-ink-3">02</span>Component shape and density from beautifului</li>
            <li class="flex gap-2.5"><span class="font-mono text-ink-3">03</span>Copy that follows stop-describing-ui</li>
        </ul>
    </header>

    <section>
        <h2 class="text-[13px] font-semibold"><span class="mr-3 font-mono text-[11px] font-normal text-ink-3">##</span>Logo</h2>
        <div class="mt-6 grid gap-4 md:grid-cols-3">
            <div class="{cardClass} grid h-40 place-items-center"><Logo size={36} /></div>
            <div class="grid h-40 place-items-center rounded-lg bg-[#000] text-[#fbfbfb]">
                <span class="text-[36px] leading-none font-semibold tracking-[-0.045em]">PrintHash.</span>
            </div>
            <div class="{cardClass} flex h-40 items-center justify-center gap-6">
                <LogoMark size={48} /><LogoMark size={32} /><LogoMark size={20} /><LogoMark size={16} />
            </div>
        </div>
    </section>

    <section>
        <h2 class="text-[13px] font-semibold"><span class="mr-3 font-mono text-[11px] font-normal text-ink-3">##</span>Color</h2>
        <div class="mt-6 space-y-10">
            {#each groups as group (group.name)}
                <div>
                    <h3 class="text-[13px] font-semibold">{group.name}</h3>
                    <div class="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {#each group.tokens as token (token)}
                            <div class="overflow-hidden rounded-lg bg-raised shadow-1">
                                <div class="h-16 border-b border-rule" style:background="var(--{token})"></div>
                                <div class="px-2.5 py-2">
                                    <p class="font-mono text-[11.5px] font-medium">{token}</p>
                                    <p class="font-mono text-[11px] text-ink-3 uppercase">{values[token] ?? ""}</p>
                                </div>
                            </div>
                        {/each}
                    </div>
                </div>
            {/each}
        </div>
    </section>

    <section>
        <h2 class="text-[13px] font-semibold"><span class="mr-3 font-mono text-[11px] font-normal text-ink-3">##</span>Type</h2>
        <div class="mt-6 space-y-4">
            <div class="{cardClass} p-6">
                <p class="font-mono text-[11px] text-ink-3">catch · Helvetica Neue 68</p>
                <p class="mt-3 text-[44px] leading-[1.1] font-medium tracking-[-0.035em] sm:text-[52px]">Print the hash.</p>
            </div>
            <div class="grid gap-4 sm:grid-cols-3">
                <div class="{cardClass} p-6">
                    <p class="font-mono text-[11px] text-ink-3">heading · 21</p>
                    <p class="mt-3 text-[21px] font-semibold tracking-[-0.02em]">{i18n.t.dashboard.title}</p>
                </div>
                <div class="{cardClass} p-6">
                    <p class="font-mono text-[11px] text-ink-3">body · 14</p>
                    <p class="mt-3 text-[14px]">{i18n.t.newContract.party.pubLabel}</p>
                </div>
                <div class="{cardClass} p-6">
                    <p class="font-mono text-[11px] text-ink-3">flavor · JetBrains Mono 11</p>
                    <HashStrip value={contracts[0]?.txid ?? ""} class="mt-3" />
                </div>
            </div>
        </div>
    </section>

    <section>
        <h2 class="text-[13px] font-semibold"><span class="mr-3 font-mono text-[11px] font-normal text-ink-3">##</span>Components</h2>
        <div class="mt-6 space-y-6">
            <div class="{cardClass} space-y-5 p-6">
                <div class="flex flex-wrap gap-2">
                    <Button>{i18n.t.newContract.next}</Button>
                    <Button variant="commit">{i18n.t.newContract.review.send}<ArrowRight class="size-4" /></Button>
                    <Button variant="secondary" size="sm">{i18n.t.newContract.upload.choose}</Button>
                    <Button variant="secondary">{i18n.t.common.back}</Button>
                    <Button variant="ghost">{i18n.t.common.cancel}</Button>
                    <Button variant="danger">{i18n.t.contractPage.actions.decline}</Button>
                </div>
                <div class="flex flex-wrap gap-2">
                    {#each ["PENDING", "SUBMITTED", "EXECUTED", "DECLINED", "INVALID"] as const as status (status)}
                        <StatusBadge {status} />
                    {/each}
                    <span class="font-mono text-[11px] text-ink-3">#issuer</span>
                    <span class="font-mono text-[11px] text-ink-3">#counterparty</span>
                </div>
                <input class={inputClass} placeholder={i18n.t.newContract.party.pubPlaceholder} />
                <Notice tone="danger" icon={Info} title={i18n.t.keyErrors.BAD_FORMAT} />
                <PixelLoader label={i18n.t.pdf.stages.decrypt} />
            </div>
            <div class="mx-auto w-full max-w-[320px]">
                <PaperSheet page={1} title={sampleDocument.title} fields={signed} />
            </div>
        </div>
    </section>
</div>
