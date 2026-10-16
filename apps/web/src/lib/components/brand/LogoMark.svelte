<script lang="ts">
    /*
     * 小さな場所で使う印。BI のロゴはワードマークだけなので、ファビコンとアイコンの大きさでだけ、頭文字とピリオドを使う。
     * K100 の正方形の中に K2 で抜く
     */
    let { size = 24, class: className = "" }: { size?: number; class?: string } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" class={className} focusable="false">
    <rect width="32" height="32" rx="7" fill="var(--ink)" />
    <text
        x="7.5"
        y="23.5"
        fill="var(--paper)"
        font-family="Helvetica Neue, Helvetica, Arial, sans-serif"
        font-weight="700"
        font-size="20"
        letter-spacing="-1">P.</text
    >
</svg>
