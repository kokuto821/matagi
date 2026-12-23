# antigravity

`plugins/matagi/` を Google Antigravity（`agy`）から使う変換・配線スクリプト置き場。

- `link-source-dirs.ts`: `skills/`・`agents/`・`hooks/` → Antigravity プラグインルート（例: `.agents/plugins/matagi`）へ相対 symlink（`rules/` は生成しない）。
- `generate-plugin-json.ts`: `plugin.json` から `name`（`^[a-zA-Z0-9-_]+$` 検証）・`description` 抽出、`$schema`（`https://antigravity.google/schemas/v1/plugin.json`）付与して Antigravity 向け `plugin.json` 出力。
- `generate-hooks-json.ts`: `plugin.json` の `hooks` → Antigravity 向け `hooks.json`（イベント別 `{ hooks: { <event>: [{ matcher, hooks: [{ type, command, timeout? }] }] } }`、Antigravity ツール名向け matcher 上書き）変換出力。

いずれも `node --experimental-strip-types <script>.ts <出力先ディレクトリ>` 実行。`generate-plugin-json.ts` / `generate-hooks-json.ts` = 出力先に既存ファイル（壊れた symlink 含む）あれば失敗、上書き = `--force` 必要。書込 = 一時ファイル経由 rename 置換、symlink / ハードリンクのリンク先書換なし。通常ファイルでも symlink でもない既存（ディレクトリ等）= `--force` でも拒否。全スクリプト = 出力先がソースツリー（`plugins/matagi/`）配下・同一なら中止。`link-source-dirs.ts` = symlink 以外の既存物は削除せずエラー。導入手順・前提事実・実機検証状況 → `plugins/matagi/documents/reference/multi-agent-support/antigravity-adapter.md` 参照。

例:

```
node --experimental-strip-types link-source-dirs.ts .agents/plugins/matagi
node --experimental-strip-types generate-plugin-json.ts .agents/plugins/matagi
node --experimental-strip-types generate-hooks-json.ts .agents/plugins/matagi
```
