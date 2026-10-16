<script lang="ts">
    import LogoMark from "#lib/components/brand/LogoMark.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
</script>

<footer class="dash-rule mt-auto border-t">
    <div
        class="mx-auto flex max-w-5xl flex-col gap-2 px-4 py-8 text-[12px] text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-8"
    >
        <div class="flex items-center gap-2"><LogoMark size={14} /><span class="font-mono">© 2026 PrintHash</span></div>
        <p class="leading-relaxed">{i18n.t.footer}</p>
    </div>
</footer>
