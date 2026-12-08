#!/usr/bin/env -S node --experimental-strip-types
/**
 * readme-rule（全ディレクトリに README.md）の機械検査。
 * git の tracked ファイルから README.md の無いディレクトリを列挙し、JSON 1 行で標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types check-readme.ts [<repo-root>]
 * repo-root の既定は cwd。exit 0 = 欠落なし / 1 = 欠落あり / 2 = エラー（stderr にメッセージ、stdout は空）。
 * 除外: パスのいずれかの区間が `__tests__` のディレクトリ、およびルート直下の `.opencode` 配下全て。
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isDirectRun } from "./is-direct-run.ts";

const ROOT = ".";
const README = "README.md";

const isExcluded = (dir: string): boolean => {
  const segments = dir.split("/");
  return segments.includes("__tests__") || segments[0] === ".opencode";
};

/** README.md が直下に無い検査対象ディレクトリを文字列順で返す。純関数。 */
export const findMissingReadmes = (trackedFiles: string[]): string[] => {
  const dirs = new Set<string>();
  const withReadme = new Set<string>();
  for (const file of trackedFiles) {
    const segments = file.split("/");
    const name = segments.pop();
    const parent = segments.length === 0 ? ROOT : segments.join("/");
    if (name === README) {
      withReadme.add(parent);
    }
    for (let i = 0; i <= segments.length; i++) {
      dirs.add(i === 0 ? ROOT : segments.slice(0, i).join("/"));
    }
  }
  return [...dirs]
    .filter((dir) => !isExcluded(dir) && !withReadme.has(dir))
    .sort();
};

const fail = (message: string): never => {
  process.stderr.write(`check-readme: ${message}\n`);
  return process.exit(2);
};

const main = (): void => {
  const args = process.argv.slice(2);
  const option = args.find((arg) => arg.startsWith("-"));
  if (option !== undefined) {
    fail(`未知のオプションです: ${option}`);
  }
  if (args.length > 1) {
    fail("引数は <repo-root> を 1 つまでしか指定できません");
  }
  const root = args[0] ?? process.cwd();
  if (!existsSync(root)) {
    fail(`リポジトリルートが存在しません: ${root}`);
  }
  const result = spawnSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    fail(
      `git ls-files に失敗しました: ${result.error?.message ?? result.stderr}`,
    );
  }
  const missing = findMissingReadmes(
    result.stdout.split("\0").filter((path) => path !== ""),
  );
  process.stdout.write(
    `${JSON.stringify({ valid: missing.length === 0, missing })}\n`,
  );
  process.exitCode = missing.length === 0 ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  main();
}
