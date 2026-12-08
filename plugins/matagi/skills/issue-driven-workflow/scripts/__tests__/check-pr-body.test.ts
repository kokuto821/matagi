// Run: vitest run skills/issue-driven-workflow/scripts (plugins/matagi/ 配下)
//
// check-pr-body.ts のテスト。PR 本文の issue 参照検査（checkPrBody）と CLI の観測可能な振る舞いを検証する。
// 規則: issue=N → Closes #N / Refs #N のどちらか一種のみ必須、かつ N 以外を指す closing keyword は禁止。
//       issue=x → closing keyword を一切含まないこと（Refs は可）。

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { withTempDir } from "../../../../hooks/__tests__/helpers/hookTestHelpers.ts";
import { checkPrBody } from "../check-pr-body.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(HERE, "..", "check-pr-body.ts");

const runCli = (args: string[]) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    encoding: "utf8",
  });

/** 本文を一時ファイルへ書き、その絶対パスで CLI を実行する。 */
const runCliWithBody = (body: string, issueArgs: string[]) =>
  withTempDir("check-pr-body-", (dir) => {
    const file = join(dir, "body.md");
    writeFileSync(file, body, "utf8");
    return runCli([...issueArgs, file]);
  });

const expectValid = (
  body: string,
  issue: string,
  keyword: "Closes" | "Refs" | null,
) => {
  // Act
  const result = checkPrBody(body, issue);

  // Assert
  expect(result).toEqual({ valid: true, keyword });
};

const expectInvalid = (body: string, issue: string) => {
  // Act
  const result = checkPrBody(body, issue);

  // Assert
  expect(result).toMatchObject({
    valid: false,
    errors: expect.arrayContaining([expect.any(String)]),
  });
};

const UNIFY_MESSAGE = "Closes に統一";

const expectInvalidWithUnify = (body: string, issue: string) => {
  // Act
  const result = checkPrBody(body, issue);

  // Assert
  expect(result).toMatchObject({
    valid: false,
    errors: expect.arrayContaining([expect.stringContaining(UNIFY_MESSAGE)]),
  });
};

describe("checkPrBody: issue=N で Closes を使う有効な本文", () => {
  test.each([
    ["Closes #12", "12"],
    ["closes #12", "12"], // 小文字
    ["CLOSES #12", "12"], // 大文字
    ["## 概要\n\n変更点。\n\nCloses #12\n", "12"], // 本文中・末尾改行
    ["Closes #12\n\n詳細は別途。", "12"],
  ])("%j は issue %s で Closes として有効", (body, issue) => {
    expectValid(body, issue, "Closes");
  });
});

describe("checkPrBody: issue=N で Refs を使う有効な本文", () => {
  test.each([
    ["Refs #12", "12"],
    ["refs #12", "12"],
    ["REFS #12", "12"],
    ["## 概要\n\nRefs #12\n", "12"],
  ])("%j は issue %s で Refs として有効", (body, issue) => {
    expectValid(body, issue, "Refs");
  });
});

describe("checkPrBody: closing keyword の表記ゆれ（大文字小文字・コロン）", () => {
  test.each([["Closes: #12"], ["CLOSES #12"], ["Closes\t#12"]])(
    "Closes の表記ゆれ %j は有効（keyword は Closes）",
    (body) => {
      expectValid(body, "12", "Closes");
    },
  );

  test.each([
    ["close #99"],
    ["closes #99"],
    ["closed #99"],
    ["fix #99"],
    ["fixes #99"],
    ["fixed #99"],
    ["resolve #99"],
    ["resolves #99"],
    ["resolved #99"],
    ["Fixes: #99"],
    ["CLOSED #99"],
    ["RESOLVES #99"],
  ])("他 issue を指す closing keyword %j は issue=12 で無効", (body) => {
    expectInvalid(`Closes #12\n${body}`, "12");
  });

  test.each([
    ["close #12"],
    ["closed #12"],
    ["fix #12"],
    ["fixes #12"],
    ["fixed: #12"],
    ["resolve #12"],
    ["resolves #12"],
    ["resolved #12"],
  ])(
    "Closes 以外の closing keyword %j は自 issue 宛でも無効（Closes に統一）",
    (body) => {
      expectInvalidWithUnify(body, "12");
    },
  );

  test("Closed #12 は自 issue 宛でも無効（Closes に統一）", () => {
    expectInvalidWithUnify("Closed #12", "12");
  });

  test("Refs #N に Fixes #N を併記すると Refs の意図に反して close されるため無効", () => {
    expectInvalidWithUnify("Refs #12\nFixes #12", "12");
  });
});

describe("checkPrBody: issue=N の参照欠落・種別の混在", () => {
  test.each([
    [""], // 空
    ["   \n"], // 空白のみ
    ["変更内容の説明のみ。issue への参照なし。"],
    ["Closes 12"], // # なし
    ["Closes#12"], // 空白なし
    ["#12"], // keyword なし
    ["Refs 12"],
  ])("参照のない本文 %j は issue=12 で無効", (body) => {
    expectInvalid(body, "12");
  });

  test("Closes #N と Refs #N の併記は無効", () => {
    expectInvalid("Closes #12\nRefs #12", "12");
  });

  test("Closes #N の重複記載は同種なので有効", () => {
    expectValid("Closes #12\n\n再掲: Closes #12", "12", "Closes");
  });

  test("N 以外を指す Refs は参照として数えず無効", () => {
    expectInvalid("Refs #13", "12");
  });
});

describe("checkPrBody: 他 issue への closing keyword の混入", () => {
  test("Closes #N に加えて Closes #M があれば無効", () => {
    expectInvalid("Closes #12\nCloses #13", "12");
  });

  test("Refs #N に加えて Fixes #M があれば無効", () => {
    expectInvalid("Refs #12\nFixes #13", "12");
  });

  test("Refs #N に加えて Refs #M は有効（Refs は自動クローズしない）", () => {
    expectValid("Refs #12\nRefs #13", "12", "Refs");
  });

  test("Closes #M のみ（N への参照なし）は無効", () => {
    expectInvalid("Closes #13", "12");
  });

  test("エラーは他 issue の番号を含む", () => {
    // Act
    const result = checkPrBody("Closes #12\nCloses #13", "12");

    // Assert
    expect(result).toMatchObject({
      valid: false,
      errors: expect.arrayContaining([expect.stringContaining("13")]),
    });
  });
});

describe("checkPrBody: 番号の境界（前方一致の禁止）", () => {
  test.each([
    ["Closes #1200", "120"], // #120 は #1200 に一致しない
    ["Refs #1200", "120"],
    ["Closes #12", "120"],
    ["Closes #120", "12"],
  ])("%j は issue=%s の参照として無効", (body, issue) => {
    expectInvalid(body, issue);
  });

  test("Closes #120 と Closes #1200 が並ぶ本文は issue=120 で無効（1200 は他 issue）", () => {
    expectInvalid("Closes #120\nCloses #1200", "120");
  });

  test("Closes #120 は issue=120 で有効", () => {
    expectValid("Closes #120", "120", "Closes");
  });

  test("Closes #120. のように末尾に句読点が続いても有効", () => {
    expectValid("Closes #120.", "120", "Closes");
  });

  test("先頭ゼロの #007 は issue=7 と別物として扱い無効", () => {
    expectInvalid("Closes #007", "7");
  });
});

describe("checkPrBody: issue=x（issue なし）", () => {
  test.each([
    [""],
    ["変更内容の説明のみ。"],
    ["Refs #12"], // Refs は許可
    ["refs #12\nRefs #34"],
    ["issue #12 に関連する（keyword なし）"],
    ["Closes は使わない方針。#12 を参照"], // keyword と # が隣接しない
  ])("closing keyword を含まない本文 %j は有効（keyword は null）", (body) => {
    expectValid(body, "x", null);
  });

  test.each([
    ["Closes #12"],
    ["closes #12"],
    ["Fixes #12"],
    ["resolved: #12"],
    ["CLOSED #12"],
    ["説明\n\nFixes #1\nRefs #2"], // Refs が混在しても closing keyword があれば無効
  ])("closing keyword を含む本文 %j は issue=x で無効", (body) => {
    expectInvalid(body, "x");
  });
});

describe("checkPrBody: キーワードの語境界・数字境界・区切り", () => {
  test("語の途中に現れる closing keyword（disclosed）は keyword と見なさない", () => {
    expectValid("disclosed #13\nCloses #12", "12", "Closes");
  });

  test("語の途中に現れる keyword（prefixes）は issue=x でも違反にならない", () => {
    expectValid("prefixes #1", "x", null);
  });

  test("番号の直後に英数字が続く Closes #12abc は issue=12 の参照として無効", () => {
    expectInvalid("Closes #12abc", "12");
  });

  test("番号の直後に英数字が続く Closes #12abc は issue=x でも違反にならない", () => {
    expectValid("Closes #12abc", "x", null);
  });

  test("N 以外を指す Refs を併記しても Closes #N は有効", () => {
    expectValid("Closes #12\nRefs #13", "12", "Closes");
  });

  test("同じ番号への別の closing keyword（fixes）を併記すると無効（Closes に統一）", () => {
    expectInvalidWithUnify("Closes #12\nfixes #12", "12");
  });

  test("keyword と # の間に改行が入る場合は参照と認めず無効", () => {
    expectInvalid("Closes\n#12", "12");
  });

  test("Refs もコロン付き（Refs: #12）で有効", () => {
    expectValid("Refs: #12", "12", "Refs");
  });
});

describe("checkPrBody: 戻り値の形", () => {
  test("有効時は errors を持たない", () => {
    // Act
    const result = checkPrBody("Closes #12", "12");

    // Assert
    expect(result).not.toHaveProperty("errors");
  });

  test("無効時は keyword を持たず errors は文字列の配列", () => {
    // Act
    const result = checkPrBody("", "12");

    // Assert
    expect(result).not.toHaveProperty("keyword");
    expect(result).toMatchObject({ valid: false });
    const errors = (result as { errors: unknown[] }).errors;
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((e) => typeof e === "string")).toBe(true);
  });

  test("複数の違反があればエラーが複数件返る", () => {
    // Act
    const result = checkPrBody("Closes #12\nRefs #12\nCloses #13", "12");

    // Assert
    expect(result).toMatchObject({ valid: false });
    expect(
      (result as { errors: string[] }).errors.length,
    ).toBeGreaterThanOrEqual(2);
  });
});

describe("check-pr-body CLI", () => {
  test("有効な本文は JSON を 1 行出力し exit 0 で終わる", () => {
    // Act
    const result = runCliWithBody("Closes #12\n", ["--issue", "12"]);

    // Assert
    expect(result.status).toBe(0);
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toEqual({
      valid: true,
      keyword: "Closes",
    });
  });

  test("Refs の本文は keyword が Refs で exit 0", () => {
    // Act
    const result = runCliWithBody("Refs #12\n", ["--issue", "12"]);

    // Assert
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ valid: true, keyword: "Refs" });
  });

  test("--issue x で closing keyword なしなら keyword null で exit 0", () => {
    // Act
    const result = runCliWithBody("説明のみ\n", ["--issue", "x"]);

    // Assert
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ valid: true, keyword: null });
  });

  test("無効な本文は errors 付きの JSON を 1 行出力し exit 1 で終わる", () => {
    // Act
    const result = runCliWithBody("参照なし\n", ["--issue", "12"]);

    // Assert
    expect(result.status).toBe(1);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.valid).toBe(false);
    expect(Array.isArray(parsed.errors)).toBe(true);
    expect(parsed.errors.length).toBeGreaterThan(0);
  });

  test("--issue x で closing keyword があれば exit 1", () => {
    // Act
    const result = runCliWithBody("Closes #12\n", ["--issue", "x"]);

    // Assert
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).valid).toBe(false);
  });

  test("他 issue への closing keyword が混入していれば exit 1", () => {
    // Act
    const result = runCliWithBody("Closes #12\nFixes #13\n", ["--issue", "12"]);

    // Assert
    expect(result.status).toBe(1);
  });

  test("UTF-8 の日本語本文を読み取って検査できる", () => {
    // Act
    const result = runCliWithBody("## 概要\n\nログ追加。\n\nCloses #12\n", [
      "--issue",
      "12",
    ]);

    // Assert
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).keyword).toBe("Closes");
  });

  test("--issue はファイル引数の後ろに置いても受理される", () => {
    // Act
    const result = withTempDir("check-pr-body-", (dir) => {
      const file = join(dir, "body.md");
      writeFileSync(file, "Closes #12\n", "utf8");
      return runCli([file, "--issue", "12"]);
    });

    // Assert
    expect(result.status).toBe(0);
  });

  test.each([
    ["--issue 未指定", []],
    ["--issue が #付き", ["--issue", "#12"]],
    ["--issue が数字でも x でもない", ["--issue", "abc"]],
    ["--issue が空文字", ["--issue", ""]],
    ["--issue が大文字 X", ["--issue", "X"]],
    ["--issue が負数", ["--issue", "-1"]],
    ["--issue の重複指定", ["--issue", "1", "--issue", "2"]],
    ["未知のオプション", ["--unknown", "--issue", "12"]],
  ])(
    "使い方の誤り（%s）は stderr に出力し exit 2、stdout は空",
    (_name, issueArgs) => {
      // Act
      const result = runCliWithBody("Closes #12\n", issueArgs as string[]);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    },
  );

  test("--issue が末尾で値なしは exit 2、stdout は空", () => {
    // Act
    const result = withTempDir("check-pr-body-", (dir) => {
      const file = join(dir, "body.md");
      writeFileSync(file, "Closes #12\n", "utf8");
      return runCli([file, "--issue"]);
    });

    // Assert
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("ファイル引数なしは exit 2、stdout は空", () => {
    // Act
    const result = runCli(["--issue", "12"]);

    // Assert
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("存在しないファイルは exit 2、stdout は空", () => {
    // Act
    const result = withTempDir("check-pr-body-", (dir) =>
      runCli(["--issue", "12", join(dir, "missing.md")]),
    );

    // Assert
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("ディレクトリなど読めないパスは exit 2、stdout は空", () => {
    // Act
    const result = withTempDir("check-pr-body-", (dir) =>
      runCli(["--issue", "12", dir]),
    );

    // Assert
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.length).toBeGreaterThan(0);
  });
});
