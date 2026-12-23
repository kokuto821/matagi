# scripts

`lint-sync` スキル専用の収集スクリプト置き場。`coding-lint-rule.md`・`test-lint-rule.md` からのルール名抽出と、対象プロダクトの `package.json`・既存 lint 設定ファイル・未出現候補の収集を決定論的に行う。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。SKILL.md からの呼び出しパス = `${CLAUDE_SKILL_DIR}/scripts/<file>`。テスト: `cd plugins/matagi && npm test`（vitest）。

| ファイル | 役割 |
|---------|------|
| `collect-lint-rules.ts` | lint ルール定義の解析と対象プロダクトの設定ファイル・テキスト上の未出現候補（コメントアウト・`"off"`・`overrides` 局所設定は除外しない）を収集し JSON 1行で返す |
| `__tests__/` | テスト一式 |
