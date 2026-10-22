# 構成

PrintHash は、Cloudflare Workers の 1 つの Worker で動くモジュラーモノリスです。cy4rp/besign の feat/bsv-onchain-contracts（Next.js の画面、TypeScript の中核、Go のリレー）を、この形に移しました。仕様は besign の docs/onchain/SPEC.md を正とし、以下では「SPEC §n」と書きます。

## 全体

```text
ブラウザ（SvelteKit の画面）
  │  同じオリジンの /v1/...
  ▼
Worker（apps/web/src/worker.ts、Hono）
  ├─ /v1/*  → @printhash/relay（Hono のルーター）→ Durable Object「Relay」1 個
  │                                               ├─ SQLite: ジャーナル、プール、予約、台帳、キャッシュ
  │                                               ├─ アラーム: 照合（30 秒ごと）、モックの採掘
  │                                               └─ 上流: ARC、WhatsOnChain（またはモックのチェーン）
  └─ それ以外 → SvelteKit（adapter-cloudflare の出力）
```

- 画面とリレーが同じオリジンなので、CORS は要りません。besign の `NEXT_PUBLIC_RELAY_URL` は使わず、`/v1` を相対で呼びます。
- Go のリレーは 1 プロセスで、ミューテックスとジャーナルで状態を守っていました。これを、名前で 1 個に決めた Durable Object に置き換えます。Durable Object は 1 個ずつ直列に動くので、プールの選択と予約を同じ形で守れます。
- 照合ループとモックのブロック生成は、Durable Object のアラームで回します。
- 利用者の IP は `CF-Connecting-IP` から取ります。besign の `TRUSTED_PROXY_CIDRS` は要りません。

## パッケージ

| パッケージ | 役割 | 移植元 |
|---|---|---|
| `apps/web` | SvelteKit の画面と Worker の入口。画面の状態と流れ（鍵、パスキー、作成、応答、ダッシュボード） | `apps/web`（Next.js） |
| `packages/bsc` | プロトコルの中核。BSC1、暗号、トランザクション、チェーンの読み取り、SPV、状態判定 | `packages/bsc` |
| `packages/relay` | リレーのモジュール。Hono のルーターと Durable Object | `services/relay`（Go） |
| `packages/pdf` | PDF から BSC1 への抽出と、BSC1 から PDF への描画 | `apps/web/src/lib/contract-pdf` |
| `packages/env` | 環境変数の読み取りと検査 | `services/relay/internal/config` |
| `packages/error` | API のエラーコードと HTTP の対応 | `services/relay/internal/apierr` |
| `packages/log` | ログ。IP や rawTx を書かない規則もここで守る | |
| `packages/db` | Durable Object の SQLite のスキーマと読み書き | `services/relay/internal/journal` ほか |
| `packages/prompt` | AI のプロンプト。今は使っていない | |

依存の向きは次のとおりです。逆向きの依存は作りません。

```text
apps/web → relay → bsc, db, env, error, log
apps/web → pdf → bsc
apps/web → bsc
```

## ネットワーク

- `NETWORK=mock`（既定）: Durable Object の中にモックのチェーンを持ちます。資金のない状態でも、作成から応答まで一通り動きます。画面には `MOCK` を出します。
- `NETWORK=test`: BSV testnet に出します。`SPONSOR_WIF`（Secret）に資金を入れた鍵が要ります。
- 画面側の検証の強さ（powLimit）は、ビルド時の定数 `PUBLIC_PRINTHASH_NETWORK` で決めます（SPEC §7.3、§7.4）。リレーの申告では緩めません。

## 開発

```sh
pnpm dev
```

- `apps/web` の `dev` は、`wrangler dev` でリレーだけの入口（`src/relay.dev.ts`）を 8787 番で動かし、`vite dev` の `/v1` をそこへ中継します。
- `pnpm build` のあと `wrangler deploy` で、画面とリレーを 1 つの Worker として出します。
