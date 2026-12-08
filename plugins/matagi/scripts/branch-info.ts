#!/usr/bin/env -S node --experimental-strip-types
/**
 * 現在のブランチ名（または引数で渡したブランチ名）を issue-driven-rule.md §1 の命名規則に沿って解析し、
 * type・issue・slug を JSON 1 行で標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types branch-info.ts [<branch>]
 * 引数が無ければ cwd の `git branch --show-current` を使う。git が失敗したら exit 1。
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type BranchType = "feat" | "fix" | "refactor" | "docs";

export type BranchInfo =
  | {
      branch: string;
      valid: true;
      type: BranchType;
      issue: string;
      slug: string;
    }
  | { branch: string; valid: false; type: null; issue: string; slug: null };

const ISSUE_PATTERN = /^[^/]+\/#(\d+)_/;
const VALID_PATTERN =
  /^(feat|fix|refactor|docs)\/#(?:\d+|x)_([a-z0-9]+(?:-[a-z0-9]+)*)$/;

/** ブランチ名を解析する。純関数。issue は抽出できなければ "x"。 */
export const parseBranch = (name: string): BranchInfo => {
  const issue = ISSUE_PATTERN.exec(name)?.[1] ?? "x";
  const match = VALID_PATTERN.exec(name);
  if (!match) {
    return { branch: name, valid: false, type: null, issue, slug: null };
  }
  return {
    branch: name,
    valid: true,
    type: match[1] as BranchType,
    issue,
    slug: match[2],
  };
};

const isDirectRun = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
};

const main = (): void => {
  const arg = process.argv[2];
  let branch = arg;
  if (branch === undefined) {
    const result = spawnSync("git", ["branch", "--show-current"], {
      encoding: "utf8",
    });
    if (result.error || result.status !== 0) {
      process.stderr.write(
        `branch-info: git branch --show-current に失敗しました: ${result.error?.message ?? result.stderr}\n`,
      );
      process.exit(1);
    }
    branch = result.stdout.trim();
  }
  process.stdout.write(`${JSON.stringify(parseBranch(branch))}\n`);
};

if (isDirectRun()) {
  main();
}
