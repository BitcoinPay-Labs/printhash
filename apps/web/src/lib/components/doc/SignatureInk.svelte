<script lang="ts">
    /* 署名のモック。手書きの線の代わりに、それらしい曲線を描く */
    let { class: className = "" }: { class?: string } = $props()
</script>

<svg viewBox="0 0 200 60" class="h-full w-full {className}" aria-hidden="true" preserveAspectRatio="xMidYMid meet">
    <path
        d="M8 44c14-26 22-34 26-30s-10 34-4 34 18-40 26-38-6 30 2 30 14-22 22-22 2 18 10 18 16-14 26-16 12 10 24 8 22-10 34-12"
        fill="none"
        stroke="currentColor"
        stroke-width="2.6"
        stroke-linecap="round"
        stroke-linejoin="round"
    />
</svg>
