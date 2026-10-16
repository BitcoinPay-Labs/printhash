# printhash

Turborepo と pnpm のモノレポです。

## 構成

| パス | 内容 |
| --- | --- |
| `apps/` | デプロイできるアプリケーション。まだありません |
| `packages/tsconfig` | 共有の TypeScript 設定 |
| `packages/log`、`packages/error`、`packages/prompt`、`packages/env`、`packages/db` | ログ、エラー、プロンプト、環境変数、データベースの集約先 |

## 開発

Node.js 24 以上と pnpm 11 以上を使います。

```sh
pnpm install
pnpm check:types
pnpm lint
pnpm format
```
