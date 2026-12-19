# Google Antigravity アダプタ

issue #59 / #133。`plugins/matagi/` を Google Antigravity（`agy`）から利用するための変換・配線スクリプトと、その前提事実・導入手順をまとめる。判断基準は `shared-rules/issue-driven-development/issue-driven-rule.md` 等の既存ルールに委ね、本ドキュメントは Antigravity 固有の事実・使い方のみを持つ。

## Antigravity のプラグイン機構（前提事実）

- プラグインはワークスペースの `.agents/plugins/<name>/` に配置するか、`agy plugins install <plugin-name>` で `~/.gemini/antigravity-cli/plugins/<name>/` にステージすると、Antigravity Agent が自動検出する。
- `plugin.json` はプラグインの marker で、`skills/`・`agents/`・`hooks.json`・`mcp_config.json` を配下から自動検出する。
- 各作業リポジトリ側での個別配線は不要 — Claude Code の marketplace と同様、プラグインディレクトリを配置するだけでよい。

出典: [Plugins | Google Antigravity Docs](https://antigravity.google/docs/plugins/)、[Where does Antigravity look for Plugins?](https://atamel.dev/posts/2026/08-18_where_agy_plugins/)（2026-09時点）。

## 対応方針

`plugins/matagi/` を唯一の source of truth のまま維持し、複製しない。

| 対象 | 方式 | 実装 |
|------|------|------|
| skills / agents / hooks 本体 | 相対 symlink（変換不要） | `link-source-dirs.ts` |
| `plugin.json` | `$schema`/`name`/`version`/`description` を生成 | `generate-plugin-json.ts` |
| `hooks.json` | イベント別形式・Antigravity 向け matcher で生成 | `generate-hooks-json.ts` |
| rules | **配置・変換不要** | — |

### rules を配置・変換しない理由

`plugins/matagi/rules/`（コアルールの自動ロード層）は #76 で廃止済みで、ルールはすべて参照層 `shared-rules/` にある。ルート `AGENTS.md` が索引と実パスを持ち、必要時にモデル自身が該当ファイルを Read する運用である（[[codex-adapter]] §rules を変換しない理由 と同じ）。このため `.agents/plugins/matagi/rules` symlink は作らない。

## plugin.json の互換性

Antigravity の `plugin.json` は必須 `name`（`^[a-zA-Z0-9-_]+$`）、任意 `description`、任意 `$schema`（`https://antigravity.google/schemas/v1/plugin.json`）のみを持つ。Claude Code の `plugin.json`（`plugins/matagi/.claude-plugin/plugin.json`）は `hooks` フィールドを直接埋め込んでおり形式が異なるため、symlink ではなく `generate-plugin-json.ts` で `name` を検証したうえで `$schema`/`name`/`version`/`description` のみを抽出したファイルを生成する。

## hooks.json の形式と matcher マッピング

`generate-hooks-json.ts` は `plugins/matagi/.claude-plugin/plugin.json` の `hooks` フィールドをイベント別形式（`{ matagi: { PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout }] }] } }`）に変換する。

Claude Code のツール名（`Bash|Edit|Write|NotebookEdit`）はそのまま複製せず、hook スクリプトのファイル名単位で `ANTIGRAVITY_MATCHER_OVERRIDES` に Antigravity 向け matcher を明示する。

| hook | Antigravity 向け matcher | 備考 |
|------|-------------------------|------|
| `protected-branch-guard.ts` | `run_command\|edit_file\|write_file` | 保護ブランチ上のコマンド実行・ファイル変更ガード |
| `pr-merge-guard.ts` | `run_command` | `gh pr merge` を常に拒否 |
| `antigravity-manifest-sync.ts` | 出力しない | Claude Code 側の同期フック（`INTENTIONALLY_EXCLUDED_SCRIPTS` で除外） |

既存 `hooks/*.ts` スクリプト本体は変更しない。`command` 中の `${CLAUDE_PLUGIN_ROOT}` は、**`agy` が `${...}` 変数展開を一切サポートしないため**、指定した出力先ディレクトリ（＝プラグインルート）の絶対パスに置換して書き出す。

## 変換・配線スクリプト

`plugins/matagi/adapters/antigravity/` に置く。

| スクリプト | 入力 | 出力 | 実行方法 |
|-----------|------|------|---------|
| `link-source-dirs.ts` | `plugins/matagi/{skills,agents,hooks}` | `<出力先ディレクトリ>/{skills,agents,hooks}`（相対 symlink） | `node --experimental-strip-types link-source-dirs.ts <出力先ディレクトリ>` |
| `generate-plugin-json.ts` | `plugins/matagi/.claude-plugin/plugin.json` | `<出力先ディレクトリ>/plugin.json`（`$schema`/`name`/`version`/`description`） | `node --experimental-strip-types generate-plugin-json.ts <出力先ディレクトリ> [--force]` |
| `generate-hooks-json.ts` | 同上の `hooks` フィールド | `<出力先ディレクトリ>/hooks.json`（イベント別形式） | `node --experimental-strip-types generate-hooks-json.ts <出力先ディレクトリ> [--force]` |

## 導入手順

リポジトリルートで実行する（出力先は `.agents/plugins/matagi`）。

```
node --experimental-strip-types plugins/matagi/adapters/antigravity/link-source-dirs.ts .agents/plugins/matagi
node --experimental-strip-types plugins/matagi/adapters/antigravity/generate-plugin-json.ts .agents/plugins/matagi
node --experimental-strip-types plugins/matagi/adapters/antigravity/generate-hooks-json.ts .agents/plugins/matagi
```

- `.agents/plugins/matagi/{skills,agents,hooks}` は `plugins/matagi/` への相対 symlink で、git 管理対象。
- `.agents/plugins/matagi/plugin.json` と `hooks.json` は生成物（`hooks.json` に絶対パスを含む）のため git 管理外（`.gitignore`）。clone 後に上記を再実行して生成する。
- `generate-plugin-json.ts` / `generate-hooks-json.ts` は、出力先に既存ファイル（壊れた symlink を含む）がある場合は失敗する。上書きするときだけ `--force` を付ける。書き込みは同一ディレクトリの一時ファイル経由の rename 置換で、symlink / ハードリンクのリンク先 inode は書き換えない。通常ファイルでも symlink でもない既存（ディレクトリ等）は `--force` でも拒否する。
- `generate-hooks-json.ts` は、matcher 未定義かつ意図的除外でもない未知のフックがある場合、および `protected-branch-guard.ts` が出力に含まれない場合に失敗する（保護ガードが黙って無効化されるのを防ぐ）。また、シェル安全でない文字を含む出力先パスや不正な event 名も拒否する。
- 全スクリプト共通で、出力先が `plugins/matagi/` 配下・同一（symlink 解決後を含む）なら中止する。`link-source-dirs.ts` は symlink 以外の既存物を削除せずエラーにする。

## agents の扱い

`agents/` は `link-source-dirs.ts` でプラグイン直下へ symlink する。対応方針・変換要否の判断は [[multi-agent-support]]（`documents/research/multi-agent-support.md`）を参照。`agents/*.md` の frontmatter フィールドの完全互換性は実機未検証であり、実機で Antigravity を導入できる環境で個別に検証すること。

## 実機検証状況

- **確認済み**: agy 1.6.1 で `agy plugin validate .agents/plugins/matagi --strict` が通過（skills 15・agents 12・hooks 1 を認識、logo 無しの note のみ）。この検証で hooks.json はトップレベルにフック名（`matagi`）を置く形式、plugin.json には `version` が必須と判明し生成スクリプトへ反映済み。各生成・配線スクリプトの変換結果と安全性は `plugins/matagi/adapters/antigravity/__tests__/` の単体テストで検証済み。
- **未確認**: 個々のスキルが description ベースで正しく自動発火するか。`agents/*.md`・`hooks.json` が実機で期待通り読み込まれ発火するか。

## 未確定事項（残るもの）

- `agents/*.md` frontmatter の Antigravity `agent.md` との完全互換性
- `generate-hooks-json.ts` が生成するフック名トップレベル形式 `hooks.json` の発火動作検証および、既存 `hooks/protected-branch-guard.ts`・`hooks/pr-merge-guard.ts` 側での Antigravity ツール名（`run_command` / `edit_file` / `write_file`）ペイロード対応
- スキルの description ベース自動発火の動作

## 関連

- [[multi-agent-support]]（`documents/research/multi-agent-support.md`） — issue #55 時点の3エージェント横断調査・対応方針
- [[codex-adapter]]（`documents/reference/multi-agent-support/codex-adapter.md`） — 同型の先行実装（issue #58）
- [[structure-rule]]（`matagi-kaji/shared-rules/repository-structure/structure-rule.md`） — `plugins/matagi/` を唯一の source of truth とする原則
