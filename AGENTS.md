## 開発ルール

作業を始める前に、https://raw.githubusercontent.com/philtzjp/startingpoint/main/START.md を curl で取得して全文を読み、書かれている手順に従ってください。

スキルは、リポジトリの直下で次を実行して入れます。

```sh
DISABLE_TELEMETRY=1 pnpm dlx skills add philtzjp/skills -a claude-code -a codex -a cursor -s github -s japanese -s turborepo -s conventions -y
DISABLE_TELEMETRY=1 pnpm dlx skills add artouc/stop-describing-ui -a claude-code -a codex -a cursor -y
```

UI の文言は stop-describing-ui スキルに従い、画面を説明する文を書きません。文言は部品に直接書かず、英語と日本語を `apps/web/src/lib/i18n/messages.js` に同じキーで足します。言語の切り替えはヘッダーの 1 か所だけにします。見た目は Philtz の BI（https://bi-workspace.philtz.workers.dev/bi）に従います。

## マージ

このリポジトリには philtz-organizer-bot がいません。github スキルのうち、`merge` ラベルを付けて bot にマージさせる手順だけを、次の手順に置き換えます。それ以外は github スキルに従います。

- マージ前チェックを済ませたら、エージェントが自分で squash マージします。
- コミットの件名は PR のタイトルにし、本文は付けません。

```sh
gh pr merge <番号> --squash --subject "<PR のタイトル>" --body ""
```

- マージ後は、github スキルのとおり `gh issue close <番号>` で Issue を閉じます。
