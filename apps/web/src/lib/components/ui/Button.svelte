<script lang="ts">
    import type { Snippet } from "svelte"
    import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements"
    import { type ButtonSize, type ButtonVariant, buttonClass } from "./styles.js"

    type Props = {
        variant?: ButtonVariant
        size?: ButtonSize
        href?: string
        class?: string
        children: Snippet
    } & HTMLButtonAttributes &
        HTMLAnchorAttributes

    let { variant = "primary", size = "md", href, class: className = "", children, type = "button", ...rest }: Props =
        $props()
</script>

{#if href}
    <a {href} class={buttonClass(variant, size, className)} {...rest}>{@render children()}</a>
{:else}
    <button {type} class={buttonClass(variant, size, className)} {...rest}>{@render children()}</button>
{/if}
