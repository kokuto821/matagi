# scripts

issue-driven-workflow スキル専用スクリプト置き場。PR 本文の issue 参照検証（決定論的処理、モデル判断不要）を置く。置き分け = `plugins/matagi/scripts/README.md` 参照（複数から使う = そちら）。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。SKILL.md からの呼び出しパス = `${CLAUDE_SKILL_DIR}/scripts/<file>`。テスト: `cd plugins/matagi && npm test`（vitest）。

| ファイル | 役割 |
|---------|------|
| `check-pr-body.ts` | `--issue <番号\|x>` と PR 本文ファイルを受け取り、参照の適合を JSON 1行（`{"valid":true,"keyword":"Closes"\|"Refs"\|null}` / `{"valid":false,"errors":[...]}`）で返す。番号指定 = `Closes #N` / `Refs #N` のいずれか1つのみ、他番号への closing keyword 禁止。受理する closing keyword は `Closes` のみ（fix/resolve 系・`closed` 等は常に不適合）。`x` = closing keyword 一切禁止。Closes / Refs の選択は判断でありスクリプトは検証しない。終了コード 0 = 適合、1 = 不適合、2 = 使用法エラー |
