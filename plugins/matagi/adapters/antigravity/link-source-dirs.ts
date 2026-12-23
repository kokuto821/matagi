/**
 * plugins/matagi/{skills,agents,hooks}/ を Google Antigravity が読み込む
 * <出力先>/{skills,agents,hooks} へ相対 symlink するスクリプト。
 *
 * Antigravity はプラグインルート（例: `.agents/plugins/matagi`）直下の
 * `skills/`・`agents/` を自動検出し、`hooks.json` は `<出力先>/hooks/*.ts` を参照する。
 * `plugins/matagi/rules/` は #76 で廃止済み（ルールはすべて参照層 `shared-rules/` にあり、
 * ルート `AGENTS.md` から参照される）のため、`rules` symlink は生成しない。
 *
 * 安全性は codex / opencode の link-source-dirs.ts と同じ:
 * - 出力先（realpath 解決後を含む）がソースツリー配下・同一なら中止する
 * - 張り直し対象が symlink 以外（実ファイル・実ディレクトリ）なら削除せずエラーにする
 *
 * 実行方法: node --experimental-strip-types link-source-dirs.ts <出力先ディレクトリ（例: .agents/plugins/matagi）>
 */

import { lstatSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { relink } from "../codex/link-source-dirs.ts";
import {
  assertOutsideSource,
  isDirectRun,
  parseOutputDirArgs,
} from "../shared.ts";

export const LINK_TARGET_DIRS = ["skills", "agents", "hooks"] as const;

const SOURCE_PLUGIN_ROOT = join(import.meta.dirname, "../../");

/** skills / agents / hooks を出力先へ相対 symlink する。生成した symlink パス一覧を返す。 */
export const linkSourceDirs = (
  outputDir: string,
  pluginRootDir: string = SOURCE_PLUGIN_ROOT,
): string[] => {
  const antigravityRoot = resolve(outputDir);
  const pluginRoot = resolve(pluginRootDir);
  assertOutsideSource(antigravityRoot, pluginRoot);

  // ソース側ディレクトリの存在と、出力先の非 symlink 衝突を先に検証し、失敗時に部分変更を残さない
  for (const dirName of LINK_TARGET_DIRS) {
    const sourceDir = join(pluginRoot, dirName);
    if (!statSync(sourceDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`リンク元のディレクトリが存在しません: ${sourceDir}`);
    }
  }

  for (const dirName of LINK_TARGET_DIRS) {
    const linkPath = join(antigravityRoot, dirName);
    const stat = lstatSync(linkPath, { throwIfNoEntry: false });
    if (stat !== undefined && !stat.isSymbolicLink()) {
      throw new Error(
        `symlink ではない既存のパスがあるため上書きしません。手動で退避・削除してください: ${linkPath}`,
      );
    }
  }

  mkdirSync(antigravityRoot, { recursive: true });

  const linkedPaths: string[] = [];
  for (const dirName of LINK_TARGET_DIRS) {
    const linkPath = join(antigravityRoot, dirName);
    relink(linkPath, join(pluginRoot, dirName));
    linkedPaths.push(linkPath);
  }
  return linkedPaths;
};

const main = () => {
  try {
    const { outputDir } = parseOutputDirArgs(process.argv.slice(2));
    const linkedPaths = linkSourceDirs(outputDir);
    console.log(
      `Antigravity 向け symlink（${LINK_TARGET_DIRS.join(" / ")}）を ${linkedPaths.length} 件生成しました: ${resolve(outputDir)}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(
      "実行方法: node --experimental-strip-types link-source-dirs.ts <出力先ディレクトリ>",
    );
    process.exit(1);
  }
};

if (isDirectRun(import.meta.url)) {
  main();
}
