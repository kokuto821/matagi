# scripts

commit スキル専用スクリプト置き場。コミットメッセージ形式の検証（決定論的処理、モデル判断不要）を置く。置き分け = `plugins/matagi/scripts/README.md` 参照（複数から使う = そちら）。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。SKILL.md からの呼び出しパス = `${CLAUDE_SKILL_DIR}/scripts/<file>`。テスト: `cd plugins/matagi && npm test`（vitest）。

| ファイル | 役割 |
|---------|------|
| `check-message.ts` | `--issue <番号>` とメッセージを受け取り、形式適合を JSON 1行（`{"valid":true}` / `{"valid":false,"errors":[...]}`）で返す。終了コード 0 = 適合、1 = 不適合、2 = 使用法エラー |
| `__tests__/` | テスト一式（SKILL.md のプレフィックス一覧との一致検証を含む） |
