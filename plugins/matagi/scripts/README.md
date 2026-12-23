# scripts

本プラグイン共通スクリプト置き場。複数スキル・エージェントが使う決定論的処理（入力→出力一意、モデル判断不要）を置く。判定基準 = `matagi-kaji/shared-rules/harness-engineering/determinism-rule.md`。

置き分け: 1スキル専用 = `skills/<name>/scripts/`、エージェント動作の強制制御 = `hooks/`、複数から使う = ここ。

実行ランタイム: Node v22.6+（`node --experimental-strip-types` で TypeScript 直接実行、ビルド不要）。スキルからの呼び出しパス = `${CLAUDE_SKILL_DIR}/../../scripts/<file>`（SKILL.md 本文では `${CLAUDE_PLUGIN_ROOT}` が展開されないため）。テスト: `cd plugins/matagi && npm test`（vitest）。

| ファイル | 役割 |
|---------|------|
| `branch-info.ts` | ブランチ名（省略時は現ブランチ）を解析し、命名規則への適合・種別・issue 番号（取れなければ `x`）・要約部を JSON 1行で返す |
| `check-readme.ts` | git 管理下ディレクトリのうち `README.md` を欠くものを列挙する（除外は readme-rule 参照。規約 = `readme-convention`） |
| `check-ui-classes.ts` | UI 実装ファイル（React / Tailwind / HTML）のクラス文字列から `space-and-radius.md` で禁止された角丸クラスを検出し JSON 1行で返す（Vue/Svelte の動的式は対象外） |
| `classify-files.ts` | git 変更差分（リポジトリルート基準）または指定パスからファイルを収集し、実装・テスト・UI 候補・その他への機械分類と domain 判定用シグナルを JSON 1行で返す |
| `is-direct-run.ts` | 呼び出し側の `import.meta.url` を受け取り、直接実行（symlink 解決後）か import かを判定する共通ヘルパー |
| `__tests__/` | テスト一式 |
