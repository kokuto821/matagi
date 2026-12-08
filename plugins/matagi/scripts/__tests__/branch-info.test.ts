// Run: vitest run scripts (plugins/matagi/ 配下)
//
// branch-info.ts のテスト。ブランチ名の解析（parseBranch）と CLI の観測可能な振る舞いを検証する。
// issue 抽出規則は commit スキルの §issue番号の取得、命名規則は issue-driven-rule.md §1 に従う。

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkoutNewBranch,
  withTempDir,
  withTempRepo,
} from "../../hooks/__tests__/helpers/hookTestHelpers.ts";
import { parseBranch } from "../branch-info.ts";

const SCRIPT_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "branch-info.ts",
);

const runCli = (cwd: string, args: string[] = []) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });

describe("parseBranch: 有効なブランチ名", () => {
  test.each([
    ["feat/#120_branch-info-script", "feat", "120", "branch-info-script"],
    ["fix/#7_a", "fix", "7", "a"],
    [
      "refactor/#118_matagi-prompt-commonization",
      "refactor",
      "118",
      "matagi-prompt-commonization",
    ],
    [
      "docs/#98_eval-summary-benchmark-table",
      "docs",
      "98",
      "eval-summary-benchmark-table",
    ],
    ["feat/#x_foo", "feat", "x", "foo"],
    ["fix/#1_v2-api3", "fix", "1", "v2-api3"],
    ["feat/#007_foo", "feat", "007", "foo"], // issue は数値化せず文字列のまま
    ["feat/#1_123", "feat", "1", "123"], // slug は数字のみでもよい
  ])("%s を type・issue・slug に分解する", (name, type, issue, slug) => {
    // Act
    const info = parseBranch(name);

    // Assert
    expect(info).toEqual({ branch: name, valid: true, type, issue, slug });
  });
});

const expectInvalid = (name: string, issue: string) => {
  // Act
  const info = parseBranch(name);

  // Assert
  expect(info).toEqual({
    branch: name,
    valid: false,
    type: null,
    issue,
    slug: null,
  });
};

describe("parseBranch: 無効なブランチ名", () => {
  test.each([
    ["main", "x"],
    ["", "x"],
    ["feat/120_foo", "x"], // # なし
    ["feat/#abc_foo", "x"], // # の後が数字でない
    ["feat/#120foo", "x"], // _ なし
    ["feat/#120", "x"], // _ も slug もなし
    ["feat/#_foo", "x"], // # の後が空
    ["feat/#xx_foo", "x"], // x は1文字のみ
    ["feat/#x1_foo", "x"],
  ])(
    "#/_ の構造または issue 部が欠ける: %j は invalid・issue %s",
    expectInvalid,
  );

  test.each([
    ["feat/#120_", "120"], // slug が空（issue は抽出する）
    ["feat/#120_foo\n", "120"], // 末尾改行
    ["feat/#120_foo\nbar", "120"], // 改行を含む
    ["feat/#120_Foo", "120"], // 大文字
    ["feat/#120_foo_bar", "120"], // アンダースコア
    ["feat/#120_foo-", "120"], // 末尾ハイフン
    ["feat/#120_-foo", "120"], // 先頭ハイフン
    ["feat/#120_foo--bar", "120"], // 連続ハイフン
    ["feat/#120_foo/bar", "120"], // slug 内スラッシュ
  ])("slug の文字種・ハイフン違反: %j は invalid・issue %s", expectInvalid);

  test.each([
    ["chore/#12_foo", "12"], // 未知の type でも issue は抽出する
    ["Feat/#12_foo", "12"], // type は小文字のみ
    ["feat/sub/#120_foo", "x"], // 入れ子スラッシュ（type と # の間）
    ["/#120_foo", "x"], // type 空
  ])("type・スラッシュ違反: %j は invalid・issue %s", expectInvalid);
});

describe("branch-info CLI", () => {
  test("引数のブランチ名を解析して JSON を 1 行出力し exit 0 で終わる", () => {
    withTempDir("branch-info-", (dir) => {
      // Act
      const result = runCli(dir, ["feat/#120_branch-info-script"]);

      // Assert
      expect(result.status).toBe(0);
      expect(result.stdout.endsWith("\n")).toBe(true);
      expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toEqual({
        branch: "feat/#120_branch-info-script",
        valid: true,
        type: "feat",
        issue: "120",
        slug: "branch-info-script",
      });
    });
  });

  test("引数が無効なブランチ名でも exit 0 で invalid の JSON を出力する", () => {
    withTempDir("branch-info-", (dir) => {
      // Act
      const result = runCli(dir, ["chore/#12_foo"]);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        branch: "chore/#12_foo",
        valid: false,
        type: null,
        issue: "12",
        slug: null,
      });
    });
  });

  test("引数なしでは cwd の git リポジトリの現在ブランチを解析する", () => {
    withTempRepo((repo) => {
      // Arrange
      checkoutNewBranch(repo, "fix/#42_null-check");

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        branch: "fix/#42_null-check",
        valid: true,
        type: "fix",
        issue: "42",
        slug: "null-check",
      });
    });
  });

  test("空文字の引数も引数として解析し、invalid・issue x を返す", () => {
    withTempDir("branch-info-", (dir) => {
      // Act（git リポジトリ外の cwd でも成功することが、git を必要としない証拠）
      const result = runCli(dir, [""]);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        branch: "",
        valid: false,
        type: null,
        issue: "x",
        slug: null,
      });
    });
  });

  test("detached HEAD では空文字として解析し invalid・issue x を返す", () => {
    withTempRepo((repo) => {
      // Arrange
      const detach = spawnSync("git", ["checkout", "--detach"], { cwd: repo });
      expect(detach.status).toBe(0);

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        branch: "",
        valid: false,
        type: null,
        issue: "x",
        slug: null,
      });
    });
  });

  test("git リポジトリ外で引数なしの場合は stderr にメッセージを出し exit 1、stdout は空", () => {
    withTempDir("branch-info-nonrepo-", (dir) => {
      // Act
      const result = runCli(dir);

      // Assert
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });
});
