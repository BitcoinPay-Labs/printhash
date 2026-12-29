<script lang="ts">
    /*
     * 登録契約先リスト。パブリックアドレス（公開鍵）・氏名・会社名・メールアドレス・メモをすべて任意で保存する
     */
    import RequireKey from "#lib/components/key/RequireKey.svelte"
    import { i18n } from "#lib/i18n.svelte.js"
    import ContactsManager from "./ContactsManager.svelte"

    const c = $derived(i18n.t.contacts)
</script>

<svelte:head>
    <title>{c.title} · PrintHash</title>
</svelte:head>

<RequireKey>
    <div class="container-page pt-10 pb-24 sm:pt-14">
        <ContactsManager />
    </div>
</RequireKey>
