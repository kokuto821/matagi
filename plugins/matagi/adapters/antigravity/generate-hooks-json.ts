/**
 * Claude Code 向け plugin.json の `hooks` フィールドを Google Antigravity 向け hooks.json に変換するスクリプト。
 *
 * command 文字列（既存 hooks/*.ts への参照）はそのまま維持し、hooks/*.ts 本体には手を加えない。
 * Antigravity（agy）は `${CLAUDE_PLUGIN_ROOT}` 変数展開をサポートしないため、出力先ディレクトリ
 * （= プラグインルート）を CLI 引数で必須指定し、絶対パスに置換して書き出す。
 *
 * matcher は Claude Code のツール名（Bash/Edit/Write/NotebookEdit）をそのまま複製せず、
 * hook スクリプトのファイル名単位で ANTIGRAVITY_MATCHER_OVERRIDES に Antigravity 向け
 * matcher を明示する（意図的に除外するフックは INTENTIONALLY_EXCLUDED_SCRIPTS に明示する）。
 *
 * 安全性:
 * - 出力先の絶対パスは `"..."` 内のシェルコマンドに埋め込まれるため、`"` `$` `` ` `` `\` や制御文字を
 *   含むパスは拒否する。event 名は /^[A-Za-z0-9_-]+$/ で検証する。
 * - plugin.json に、Antigravity 向け matcher も意図的除外も定義されていないフックがあれば失敗させる
 *   （新フックの黙った脱落を防ぐ）。protected-branch-guard が出力に無い場合も失敗させる。
 * - 既存の <出力先>/hooks.json（壊れた symlink を含む）は --force 指定が無ければ上書きせず失敗する。
 *   書き込みは同一ディレクトリの一時ファイル経由の renameSync 置換で、既存が symlink / ハードリンクでも
 *   リンク先の inode は書き換えず hooks.json のエントリだけを差し替える（部分書き込みも残さない）。
 *   通常ファイルでも symlink でもない既存（ディレクトリ等）は --force でも拒否する。
 * - 出力先がソースツリー（plugins/matagi）配下・同一なら中止する。
 *
 * 実行方法: node --experimental-strip-types generate-hooks-json.ts <出力先ディレクトリ（プラグインルート）> [--force]
 */

import { lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertShellSafePath,
  type ClaudeHookCommand,
  type ClaudeHookMatcher,
  type ClaudePluginManifest,
  hookScriptName,
} from "../codex/generate-hooks-config.ts";
import {
  assertOutsideSource,
  assertReplaceableOutput,
  isDirectRun,
  parseOutputDirArgs,
  readClaudePluginJson,
  writeFileReplacing,
} from "../shared.ts";

export type { ClaudeHookCommand, ClaudeHookMatcher, ClaudePluginManifest };
export { assertShellSafePath, hookScriptName };

// hook スクリプトのファイル名 → Antigravity 向け matcher（正規表現文字列）。
// protected-branch-guard.ts: 保護ブランチ上のコマンド実行・ファイル編集を拒否する。
// pr-merge-guard.ts: `gh pr merge`（コマンド実行経由）を拒否する。ファイル編集ツールは無関係。
// antigravity-manifest-sync.ts: Claude Code 側から Antigravity 向けマニフェストを再生成する
//   同期処理のため、Antigravity 側の hooks.json には出力しない（INTENTIONALLY_EXCLUDED_SCRIPTS）。
export const ANTIGRAVITY_MATCHER_OVERRIDES: Record<string, string> = {
  "protected-branch-guard.ts": "run_command|edit_file|write_file",
  "pr-merge-guard.ts": "run_command",
};

// Antigravity へ意図的に出力しないフック。ここにも ANTIGRAVITY_MATCHER_OVERRIDES にも無いフックは未対応としてエラーにする
export const INTENTIONALLY_EXCLUDED_SCRIPTS = new Set([
  "antigravity-manifest-sync.ts",
]);

// 出力に必ず含まれていなければならないフック（欠落＝保護が黙って外れるため失敗させる）
const REQUIRED_SCRIPT = "protected-branch-guard.ts";

const SOURCE_PLUGIN_ROOT = join(import.meta.dirname, "../../");

const EVENT_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

export type AntigravityHookCommand = {
  /** フック種別（コマンド実行固定） */
  type: "command";
  /** 実行するコマンド文字列（${CLAUDE_PLUGIN_ROOT} は絶対パス展開済み） */
  command: string;
  /** タイムアウト秒数（元設定に定義がある場合のみ付与） */
  timeout?: number;
};

export type AntigravityHookMatcher = {
  /** Antigravity ツール名に一致させる正規表現 */
  matcher: string;
  /** 一致時に実行するフックコマンド一覧 */
  hooks: AntigravityHookCommand[];
};

export type AntigravityHooksManifest = {
  /** フック名（matagi）→ イベント名ごとのフック定義（agy plugin validate 実機確認済み形式） */
  matagi: Record<string, AntigravityHookMatcher[]>;
};

export type GenerateHooksJsonOptions = {
  /** 既存の hooks.json を強制上書きするか */
  force?: boolean;
};

/**
 * plugin.json の hooks を Antigravity 向け hooks.json マニフェストへ変換する。
 * 不正な event 名、未対応（matcher 未定義かつ意図的除外でもない）のフック、
 * protected-branch-guard の欠落（0件を含む）は Error を投げる。
 */
export const toAntigravityHooks = (
  source: ClaudePluginManifest,
  pluginRoot: string,
): AntigravityHooksManifest => {
  assertShellSafePath(pluginRoot);

  const hooksByEvent: Record<string, AntigravityHookMatcher[]> = {};
  const unsupported: string[] = [];
  let hasRequiredScript = false;

  for (const [event, matchers] of Object.entries(source.hooks ?? {})) {
    if (!EVENT_NAME_PATTERN.test(event)) {
      throw new Error(
        `event 名は ${EVENT_NAME_PATTERN} に一致する必要があります: ${JSON.stringify(event)}`,
      );
    }

    const eventMatchers: AntigravityHookMatcher[] = [];
    for (const { hooks } of matchers) {
      for (const hook of hooks) {
        const scriptName = hookScriptName(hook.command);
        if (
          scriptName !== null &&
          INTENTIONALLY_EXCLUDED_SCRIPTS.has(scriptName)
        ) {
          continue;
        }
        const antigravityMatcher =
          scriptName === null
            ? undefined
            : ANTIGRAVITY_MATCHER_OVERRIDES[scriptName];
        if (antigravityMatcher === undefined) {
          unsupported.push(`${event}: ${scriptName ?? hook.command}`);
          continue;
        }
        // agy は ${...} 変数展開をサポートしないため絶対パスに置換する
        const command = hook.command.replaceAll(
          "${CLAUDE_PLUGIN_ROOT}",
          pluginRoot,
        );
        const commandEntry: AntigravityHookCommand = {
          type: "command",
          command,
        };
        if (hook.timeout !== undefined) {
          commandEntry.timeout = hook.timeout;
        }
        eventMatchers.push({
          matcher: antigravityMatcher,
          hooks: [commandEntry],
        });
        if (scriptName === REQUIRED_SCRIPT) {
          hasRequiredScript = true;
        }
      }
    }

    if (eventMatchers.length > 0) {
      hooksByEvent[event] = eventMatchers;
    }
  }

  if (unsupported.length > 0) {
    throw new Error(
      `Antigravity 向け matcher（ANTIGRAVITY_MATCHER_OVERRIDES）も意図的除外（INTENTIONALLY_EXCLUDED_SCRIPTS）も未定義のフックがあります: ${unsupported.join(", ")}`,
    );
  }
  if (!hasRequiredScript) {
    throw new Error(
      `${REQUIRED_SCRIPT} のエントリが出力に含まれません（plugin.json の hooks を確認してください）`,
    );
  }
  return { matagi: hooksByEvent };
};

/** hooks.json を <outputDir>/hooks.json へ書き出す。既存ファイルは force 無しでは Error。出力パスを返す。 */
export const generateHooksJson = (
  outputDir: string,
  options: GenerateHooksJsonOptions = {},
  source: ClaudePluginManifest = readClaudePluginJson<ClaudePluginManifest>(),
  sourcePluginRoot: string = SOURCE_PLUGIN_ROOT,
): string => {
  const pluginRoot = resolve(outputDir);
  assertOutsideSource(pluginRoot, sourcePluginRoot);
  const outputPath = join(pluginRoot, "hooks.json");

  // 変換（検証）を先に行い、失敗時に何も書かない
  const content = `${JSON.stringify(toAntigravityHooks(source, pluginRoot), null, 2)}\n`;

  if (
    lstatSync(outputPath, { throwIfNoEntry: false }) !== undefined &&
    !options.force
  ) {
    throw new Error(
      `${outputPath} が既に存在します。上書きするには --force を指定してください`,
    );
  }
  assertReplaceableOutput(outputPath);
  mkdirSync(pluginRoot, { recursive: true });
  // symlink 越しに書くとリンク先（ソースツリー内のファイル等）を上書きしてしまうため、
  // 一時ファイルへ書いて rename で hooks.json のエントリ自体を置換する
  writeFileReplacing(outputPath, content);
  return outputPath;
};

const USAGE = [
  "実行方法: node --experimental-strip-types generate-hooks-json.ts <出力先ディレクトリ（プラグインルート）> [--force]",
  "  --force: 既存の <出力先>/hooks.json を置換する（指定が無ければ既存時は失敗）",
];

const main = () => {
  try {
    const { outputDir, flags } = parseOutputDirArgs(process.argv.slice(2), [
      "--force",
    ]);
    const outputPath = generateHooksJson(outputDir, {
      force: flags.has("--force"),
    });
    console.log(`Antigravity hooks.json を出力しました: ${outputPath}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    USAGE.forEach((line) => console.error(line));
    process.exit(1);
  }
};

if (isDirectRun(import.meta.url)) {
  main();
}
