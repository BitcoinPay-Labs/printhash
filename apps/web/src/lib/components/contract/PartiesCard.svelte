<script lang="ts">
    /*
     * 当事者の公開鍵と表示名。鍵が契約の当事者を決め、表示名は申告にすぎないので、
     * 鍵の指紋を大きく、表示名には申告の印を付けて区別する
     */
    import { fp, type Meta, Party, toHex } from "@printhash/bsc"
    import Badge from "#lib/components/ui/Badge.svelte"
    import HashStrip from "#lib/components/ui/HashStrip.svelte"
    import { cardClass, sectionTitleClass } from "#lib/components/ui/styles.js"
    import { i18n } from "#lib/i18n.svelte.js"

    let { meta, role }: { meta: Pick<Meta, "issuerPub" | "counterpartyPub" | "issuerName" | "counterpartyName">; role: Party | null } =
        $props()

    const c = $derived(i18n.t.contractPage)
    const parties = $derived([
        {
            role: Party.Issuer,
            keyLabel: c.issuerKey,
            pub: meta.issuerPub,
            nameLabel: c.issuerName,
            name: meta.issuerName,
            note: i18n.t.common.selfDeclared,
        },
        {
            role: Party.Counterparty,
            keyLabel: c.counterpartyKey,
            pub: meta.counterpartyPub,
            nameLabel: c.counterpartyName,
            name: meta.counterpartyName,
            note: c.counterpartyNameNote,
        },
    ])
</script>

<section class="{cardClass} p-5">
    <h2 class={sectionTitleClass}>{c.partiesTitle}</h2>
    <ul class="mt-3 divide-y divide-rule">
        {#each parties as party (party.role)}
            {@const mine = party.role === role}
            <li class="space-y-2 py-4 first:pt-1 last:pb-0">
                <div class="flex items-center justify-between gap-2">
                    <span class="inline-flex items-center gap-2 text-[12.5px] text-ink-3">
                        <span
                            class="size-2 rounded-full {party.role === Party.Issuer ? 'bg-accent' : 'bg-note'}"
                            aria-hidden="true"
                        ></span>{party.keyLabel}
                    </span>
                    {#if mine}<Badge tone={party.role === Party.Issuer ? "strong" : "info"}>{c.you}</Badge>{/if}
                </div>
                <p class="hash text-[17px] font-semibold tracking-[0.04em] text-ink">{fp(party.pub)}</p>
                <HashStrip value={toHex(party.pub)} class="text-[11px] leading-5 text-ink-3" />
                {#if party.name}
                    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1 pt-1">
                        <span class="text-[12px] text-ink-3">{party.nameLabel}</span>
                        <span class="text-[14px] text-ink">{party.name}</span>
                        <span class="text-[11px] text-ink-3">{party.note}</span>
                    </div>
                {/if}
            </li>
        {/each}
    </ul>
</section>
