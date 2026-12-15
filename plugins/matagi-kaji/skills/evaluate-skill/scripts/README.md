# scripts

evaluate-skill 専用スクリプト置き場。出力先解決・iteration 採番・ベンチマーク/trigger 集計（決定論的処理、モデル判断不要）を置く。置き分け = `plugins/matagi-kaji/scripts/README.md` 参照。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。SKILL.md からの呼び出しパス = `${CLAUDE_SKILL_DIR}/scripts/<file>`。テスト: `cd plugins/matagi-kaji && npx vitest run`。

| ファイル | 役割 |
|---------|------|
| `eval-cli.ts` | サブコマンド `resolve-output-dir` / `next-iteration` / `summarize` を提供し、結果を JSON 1 行で stdout へ出力する（exit 0 = ok / 1 = 確認・中断・不正入力 / 2 = 使用法・I/O エラー） |
| `__tests__/` | テスト一式 |
