// Run: vitest run skills/commit/scripts (plugins/matagi/ 配下)
//
// check-message.ts のテスト。コミットメッセージ 1 行目の書式検査（checkMessage）と CLI の観測可能な振る舞いを検証する。
// 書式規則は commit スキル（SKILL.md）の形式・プレフィックス一覧に従う。

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { checkMessage, PREFIXES } from "../check-message.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(HERE, "..", "check-message.ts");
const SKILL_MD_PATH = join(HERE, "..", "..", "SKILL.md");

const runCli = (args: string[]) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    encoding: "utf8",
  });

const expectValid = (message: string, expectedIssue?: string) => {
  // Act
  const result = checkMessage(message, expectedIssue);

  // Assert
  expect(result).toEqual({ valid: true });
};

const expectInvalid = (message: string, expectedIssue?: string) => {
  // Act
  const result = checkMessage(message, expectedIssue);

  // Assert
  expect(result.valid).toBe(false);
  if (!result.valid) {
    expect(result.errors.length).toBeGreaterThan(0);
  }
};

describe("PREFIXES", () => {
  test("定義順どおりのプレフィックスを公開する", () => {
    // Assert
    expect([...PREFIXES]).toEqual([
      "feat",
      "fix",
      "refactor",
      "style",
      "test",
      "docs",
      "chore",
      "remove",
      "rename",
    ]);
  });
});

describe("checkMessage: 有効なメッセージ", () => {
  test.each(
    [
      "feat",
      "fix",
      "refactor",
      "style",
      "test",
      "docs",
      "chore",
      "remove",
      "rename",
    ].map((prefix) => [prefix]),
  )("プレフィックス %s は有効", (prefix) => {
    expectValid(`#51 ${prefix}: ログ不足解消のためログを追加する`);
  });

  test.each([
    ["#51 feat: ユーザー管理のためログイン機能を追加する"],
    ["#x fix: 表記揺れ解消のため誤字を修正する"], // issue なし
    ["#007 docs: 手順更新のため README を更新する"], // 先頭ゼロも数字
    ["#1 chore: 依存更新のためパッケージを更新する"], // 名詞句 + のため
    ["#51 feat: 理由のため追加する\n"], // 末尾改行
  ])("%j は有効", (message) => {
    expectValid(message);
  });
});

describe("checkMessage: issue 部の違反", () => {
  test.each([
    ["51 feat: 理由のため追加する"], // # なし
    ["#abc feat: 理由のため追加する"], // 数字でない
    ["#xx feat: 理由のため追加する"], // x は 1 文字のみ
    ["#x1 feat: 理由のため追加する"],
    ["# feat: 理由のため追加する"], // 空
    ["#51feat: 理由のため追加する"], // issue と prefix の間の空白なし
    ["#51  feat: 理由のため追加する"], // 空白が 2 個
    ["#５１ feat: 理由のため追加する"], // 全角数字
  ])("%j は無効", expectInvalid);
});

describe("checkMessage: プレフィックスの違反", () => {
  test.each([
    ["#51 feature: 理由のため追加する"], // 未知
    ["#51 Feat: 理由のため追加する"], // 大文字
    ["#51 FIX: 理由のため追加する"],
    ["#51 : 理由のため追加する"], // 空
    ["#51 理由のため追加する"], // プレフィックスなし
  ])("%j は無効", expectInvalid);
});

describe("checkMessage: 区切り・文型の違反", () => {
  test.each([
    ["#51 feat 理由のため追加する"], // コロンなし
    ["#51 feat:理由のため追加する"], // コロン後の空白なし
    ["#51 feat : 理由のため追加する"], // コロン前の空白
    ["#51 feat: 追加する"], // のため なし
    ["#51 feat: 理由のため追加"], // 末尾が する でない
    ["#51 feat: 理由のため追加する。"], // 末尾に句点
    ["#1 chore: 依存が古いため パッケージを更新する"], // のため ではなく ため
    ["#51 feat: 理由のため追加する "], // 末尾の空白
    [" #51 feat: 理由のため追加する"], // 先頭の空白
    ["\n#51 feat: 理由のため追加する"], // 1 行目が空
  ])("%j は無効", expectInvalid);

  test.each([
    ["#51 feat: のためする"], // 理由部・行為部ともに空
    ["#51 feat: 理由のためする"], // 行為部が空
    ["#51 feat: "], // 説明が空
    ["#51 feat:"],
  ])("説明部の欠落 %j は無効", expectInvalid);
});

describe("checkMessage: 空・複数行", () => {
  test("空文字は無効", () => {
    expectInvalid("");
  });

  test("空白のみは無効", () => {
    expectInvalid("   ");
  });

  test("1 行目が有効なら 2 行目以降が任意でも有効", () => {
    // Arrange
    const message = [
      "#51 feat: 理由のため追加する",
      "",
      "本文は何でもよい。形式に従わない行 !!!",
      "",
      "Co-Authored-By: Someone <someone@example.com>",
    ].join("\n");

    // Act & Assert
    expectValid(message);
  });

  test("CRLF 改行でも 1 行目のみを検査する", () => {
    expectValid("#51 feat: 理由のため追加する\r\n\r\nCo-Authored-By: X");
  });

  test("1 行目が無効なら 2 行目以降が有効な形式でも無効", () => {
    expectInvalid("余計な前置き\n#51 feat: 理由のため追加する");
  });
});

describe("checkMessage: 期待 issue との照合", () => {
  test.each([
    ["#51 feat: 理由のため追加する", "51"],
    ["#x fix: 理由のため修正する", "x"],
    ["#007 fix: 理由のため修正する", "007"],
  ])("%s は期待 issue %s と一致し有効", expectValid);

  test.each([
    ["#51 feat: 理由のため追加する", "52"],
    ["#51 feat: 理由のため追加する", "5"], // 前方一致は不一致
    ["#51 feat: 理由のため追加する", "x"],
    ["#x fix: 理由のため修正する", "51"],
    ["#007 fix: 理由のため修正する", "7"], // 文字列比較
  ])("%s は期待 issue %s と不一致で無効", expectInvalid);

  test("書式が正しくても issue 不一致ならエラーが 1 件以上返る", () => {
    // Act
    const result = checkMessage("#51 feat: 理由のため追加する", "52");

    // Assert
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors.some((e) => e.includes("52"))).toBe(true);
    }
  });

  test("期待 issue を省略した場合は issue の値を問わない", () => {
    expectValid("#999 feat: 理由のため追加する");
  });
});

describe("check-message CLI", () => {
  test("有効なメッセージは JSON を 1 行出力し exit 0 で終わる", () => {
    // Act
    const result = runCli(["#51 feat: 理由のため追加する"]);

    // Assert
    expect(result.status).toBe(0);
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toEqual({ valid: true });
  });

  test("無効なメッセージは errors 付きの JSON を出力し exit 1 で終わる", () => {
    // Act
    const result = runCli(["不正なメッセージ"]);

    // Assert
    expect(result.status).toBe(1);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.valid).toBe(false);
    expect(Array.isArray(parsed.errors)).toBe(true);
    expect(parsed.errors.length).toBeGreaterThan(0);
  });

  test("--issue が一致すれば exit 0", () => {
    // Act
    const result = runCli(["--issue", "51", "#51 feat: 理由のため追加する"]);

    // Assert
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ valid: true });
  });

  test("--issue が不一致なら exit 1", () => {
    // Act
    const result = runCli(["--issue", "52", "#51 feat: 理由のため追加する"]);

    // Assert
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).valid).toBe(false);
  });

  test("--issue 指定でも書式不正なら exit 1", () => {
    // Act
    const result = runCli(["--issue", "51", "不正"]);

    // Assert
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).valid).toBe(false);
  });

  test("--issue x は #x のメッセージと一致して exit 0", () => {
    // Act
    const result = runCli(["--issue", "x", "#x fix: 理由のため修正する"]);

    // Assert
    expect(result.status).toBe(0);
  });

  test("複数行メッセージは 1 行目のみ検査して exit 0", () => {
    // Act
    const result = runCli([
      "#51 feat: 理由のため追加する\n\nCo-Authored-By: X <x@example.com>",
    ]);

    // Assert
    expect(result.status).toBe(0);
  });

  test.each([
    ["メッセージ引数なし", []],
    ["未知のオプション", ["--unknown", "#51 feat: 理由のため追加する"]],
    ["--issue に値なし", ["--issue"]],
    [
      "--issue に値なし（メッセージのみ後続せず）",
      ["#51 feat: 理由のため追加する", "--issue"],
    ],
  ])(
    "使い方の誤り（%s）は stderr に出力し exit 2、stdout は空",
    (_name, args) => {
      // Act
      const result = runCli(args as string[]);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    },
  );
});

describe("SKILL.md との同期（ドリフト防止）", () => {
  test("プレフィックス一覧の箇条書きが PREFIXES と同じ順で一致する", () => {
    // Arrange
    const lines = readFileSync(SKILL_MD_PATH, "utf8").split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === "# プレフィックス一覧");
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^#{1,6}\s/.test(l));
    const section = end === -1 ? rest : rest.slice(0, end);

    // Act
    const names = section
      .map((l) => /^-\s+`([^`]+)`/.exec(l)?.[1])
      .filter((n): n is string => n !== undefined);

    // Assert
    expect(names).toEqual([...PREFIXES]);
  });
});
