# prompt-commons

スキル・サブエージェントに複製されていた定型文の共通文言ファイル置き場。1ファイル = 1文言。ファイル名（kebab-case）が識別子。

各プロンプトは `<!-- @import plugins/matagi/prompt-commons/<name>.md -->` ブロックで参照する。ブロック内の本文は展開結果（生成物）で、直接編集しない。文言を変える場合は本ディレクトリのファイルを編集し、`matagi-kaji` の `prompt-commonization` スキルの `expand` で展開本文を同期、`check` で整合を確認する。

判断基準・記法 = `plugins/matagi-kaji/shared-rules/prompt-commonization/commonization-rule.md`。ルール相当の文言は置かず、`shared-rules/` から `[[link]]` で参照する。

## 運用上の注意

- 共通化の目的 = 複製文言のドリフト防止。トークン削減ではない。展開本文は各プロンプトに残るうえ、ブロックのコメント行ぶん実行時の文字数は増える。
- 対象 = `plugins/matagi/` の `skills/*/SKILL.md`・`agents/*.md`。
- `plugins/matagi-kaji/prompt-commons/` とは別に持つ。プラグインごとに閉じるため、片方だけ導入した環境でも `check` が壊れない。同名の文言（`transition-note.md` など）は両方に同一本文で置く。
- 「凡例: 黄 = ユーザーの確認・承認」のみの行は短文のため、共通化していない。
- 文言ファイルは本 README 以外の `*.md`。

| ファイル | 内容 |
|----------|------|
| `transition-note.md` | 構造図の直後に置く「遷移は図に従い…」の1文 |
| `legend-delegation.md` | 図の凡例（青 = 委譲） |
| `legend-user-and-delegation.md` | 図の凡例（黄 = ユーザーの確認・承認、青 = 委譲） |
| `mechanical-items-note.md` | `frontend-code-reviewer`・`frontend-test-reviewer` の機械的判定項目の扱いの注記 |
| `ui-design-index-entry.md` | `ui-designer`・`ui-reviewer` の UI ルール索引の入口の指示 |
| `ui-viewpoint-index-only.md` | `ui-designer`・`ui-reviewer` の観点名のみ提示する指示 |

導入の経緯は issue #118。
