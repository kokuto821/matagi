/**
 * Claude Code 向け plugin.json を Google Antigravity 向け plugin.json に変換するスクリプト。
 *
 * Antigravity の plugin.json は必須 `name`（`^[a-zA-Z0-9-_]+$`）、任意 `description`、
 * 任意 `$schema`、`version`（agy plugin validate --strict で必須）を持ち、`hooks` フィールドは持たない（hooks は hooks.json で別管理）。
 * plugin.json は Antigravity 仕様上プラグインルート直下に置く必要があるため、
 * 出力先ディレクトリ（= プラグインルート）を CLI 引数で必須指定する（generate-hooks-json.ts と方針を揃える）。
 *
 * 安全性:
 * - `name` が `^[a-zA-Z0-9-_]+$` に一致しない場合は変換を中止し、何も書かない。
 * - 既存の <出力先>/plugin.json（壊れた symlink を含む）は --force 指定が無ければ上書きせず失敗する。
 *   書き込みは同一ディレクトリの一時ファイル経由の renameSync 置換で、既存が symlink / ハードリンクでも
 *   リンク先の inode は書き換えず plugin.json のエントリだけを差し替える（部分書き込みも残さない）。
 *   通常ファイルでも symlink でもない既存（ディレクトリ等）は --force でも拒否する。
 * - 出力先がソースツリー（plugins/matagi）配下・同一なら中止する。
 *
 * 実行方法: node --experimental-strip-types generate-plugin-json.ts <出力先ディレクトリ（プラグインルート）> [--force]
 */

import { lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertOutsideSource,
  assertReplaceableOutput,
  isDirectRun,
  parseOutputDirArgs,
  readClaudePluginJson,
  writeFileReplacing,
} from "../shared.ts";

export const PLUGIN_SCHEMA_URL =
  "https://antigravity.google/schemas/v1/plugin.json";

// Antigravity plugin.json の name 仕様（^[a-zA-Z0-9-_]+$）
export const PLUGIN_NAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

const SOURCE_PLUGIN_ROOT = join(import.meta.dirname, "../../");

export const DEFAULT_PLUGIN_VERSION = "0.1.0";

export type ClaudePluginManifest = {
  /** プラグイン名 */
  name?: unknown;
  /** プラグインのバージョン（省略時は DEFAULT_PLUGIN_VERSION） */
  version?: unknown;
  /** プラグインの説明 */
  description?: unknown;
};

export type AntigravityPluginManifest = {
  /** Antigravity plugin.json のスキーマ URL */
  $schema: string;
  /** プラグイン名（^[a-zA-Z0-9-_]+$） */
  name: string;
  /** プラグインのバージョン */
  version: string;
  /** プラグインの説明（元設定に定義がある場合のみ付与） */
  description?: string;
};

export type GeneratePluginJsonOptions = {
  /** 既存の plugin.json を強制上書きするか */
  force?: boolean;
};

/**
 * Claude Code 向け plugin.json を Antigravity 向け plugin.json マニフェストへ変換する。
 * name が ^[a-zA-Z0-9-_]+$ に一致しない場合、または description が文字列以外の場合は Error を投げる。
 */
export const toAntigravityManifest = (
  source: ClaudePluginManifest,
): AntigravityPluginManifest => {
  if (
    typeof source.name !== "string" ||
    !PLUGIN_NAME_PATTERN.test(source.name)
  ) {
    throw new Error(
      `プラグイン名（name）は ^[a-zA-Z0-9-_]+$ に一致する文字列である必要があります: ${JSON.stringify(source.name)}`,
    );
  }

  if (
    source.version !== undefined &&
    (typeof source.version !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(source.version))
  ) {
    throw new Error(
      `version は semver（例: 0.1.0）である必要があります: ${JSON.stringify(source.version)}`,
    );
  }
  const manifest: AntigravityPluginManifest = {
    $schema: PLUGIN_SCHEMA_URL,
    name: source.name,
    version: source.version ?? DEFAULT_PLUGIN_VERSION,
  };

  if (source.description !== undefined) {
    if (typeof source.description !== "string") {
      throw new Error(
        `description は文字列である必要があります: ${JSON.stringify(source.description)}`,
      );
    }
    manifest.description = source.description;
  }

  return manifest;
};

/** plugin.json を <outputDir>/plugin.json へ書き出す。既存ファイルは force 無しでは Error。出力パスを返す。 */
export const generatePluginJson = (
  outputDir: string,
  options: GeneratePluginJsonOptions = {},
  source: ClaudePluginManifest = readClaudePluginJson<ClaudePluginManifest>(),
  sourcePluginRoot: string = SOURCE_PLUGIN_ROOT,
): string => {
  const pluginRoot = resolve(outputDir);
  assertOutsideSource(pluginRoot, sourcePluginRoot);
  const outputPath = join(pluginRoot, "plugin.json");

  // 変換（検証）を先に行い、失敗時に何も書かない
  const content = `${JSON.stringify(toAntigravityManifest(source), null, 2)}\n`;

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
  // 一時ファイルへ書いて rename で plugin.json のエントリ自体を置換する
  writeFileReplacing(outputPath, content);
  return outputPath;
};

const USAGE = [
  "実行方法: node --experimental-strip-types generate-plugin-json.ts <出力先ディレクトリ（プラグインルート）> [--force]",
  "  --force: 既存の <出力先>/plugin.json を置換する（指定が無ければ既存時は失敗）",
];

const main = () => {
  try {
    const { outputDir, flags } = parseOutputDirArgs(process.argv.slice(2), [
      "--force",
    ]);
    const outputPath = generatePluginJson(outputDir, {
      force: flags.has("--force"),
    });
    console.log(`Antigravity plugin.json を出力しました: ${outputPath}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    USAGE.forEach((line) => console.error(line));
    process.exit(1);
  }
};

if (isDirectRun(import.meta.url)) {
  main();
}
