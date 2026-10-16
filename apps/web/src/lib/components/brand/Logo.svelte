<script lang="ts">
    /* ワードマーク。BI の「Philtz.」にならい、欧文の社名にピリオドを打つ */
    let { size = 20, class: className = "" }: { size?: number; class?: string } = $props()
</script>

<span
    class="wordmark inline-block font-semibold leading-none tracking-[-0.045em] text-ink {className}"
    style:font-size="{size}px"
    style:font-family="'Helvetica Neue', Helvetica, Arial, sans-serif">PrintHash.</span
>
