# scripts

本プラグイン共通スクリプト置き場。複数スキル・エージェントが使う決定論的処理（入力→出力一意、モデル判断不要）を置く。判定基準 = `shared-rules/harness-engineering/determinism-rule.md`。

置き分け: 1スキル専用 = `skills/<name>/scripts/`、複数から使う = ここ。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。テスト: `cd plugins/matagi-kaji && npm test`（vitest）。

| ファイル | 役割 |
|---------|------|
| `lint-assets.ts` | スキル（`SKILL.md`）・エージェント（`agents/*.md`）の命名・フロントマター・文字数・行数・`evals/README.md` 有無を静的検査し JSON 1 行で返す |
| `lint-procedure.ts` | スキル・エージェントの手順セクション（1ファイルにつき単一の手順セクション前提）にある mermaid フローチャート（記法・レーン・分岐・色分け・固定文）を静的検査し JSON 1 行で返す |
| `check-index.ts` | `AGENTS.md` 索引・`[[slug]]` 相互リンク・`ARCHITECTURE.md` ツリーの存在を静的検査し JSON 1 行で返す |
| `check-node-preflight.mjs` | Node バージョン（既定 v22.6.0+）と `--experimental-strip-types` 実行可否を検証し JSON 1 行で返す（Node 22.6 未満でも動かすため素の ESM） |
| `__tests__/` | テスト一式 |
