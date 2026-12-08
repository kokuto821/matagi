// Run: vitest run scripts (plugins/matagi/ 配下)
//
// check-readme.ts のテスト。readme-rule（全ディレクトリに README.md）の機械検査として、
// 欠落ディレクトリの算出（findMissingReadmes）と CLI の観測可能な振る舞いを検証する。

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  withTempDir,
  withTempRepo,
} from "../../hooks/__tests__/helpers/hookTestHelpers.ts";
import { findMissingReadmes } from "../check-readme.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(TEST_DIR, "..", "check-readme.ts");
const REPO_ROOT = join(TEST_DIR, "..", "..", "..", "..");

const runCli = (cwd: string, args: string[] = []) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });

const addTracked = (repo: string, files: string[]) => {
  for (const file of files) {
    const path = join(repo, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x\n");
  }
  const added = spawnSync("git", ["add", "."], { cwd: repo, encoding: "utf8" });
  if (added.status !== 0) {
    throw new Error(`git add failed: ${added.stderr}`);
  }
};

describe("findMissingReadmes: README の有無", () => {
  test.each([
    ["ルートに README.md がある", ["README.md"], []],
    ["ルートに README.md が無い", ["a.txt"], ["."]],
    ["tracked ファイルが空", [], []],
    ["子ディレクトリに README.md が無い", ["README.md", "src/a.ts"], ["src"]],
    [
      "全ディレクトリに README.md がある",
      ["README.md", "src/README.md", "src/a.ts"],
      [],
    ],
    [
      "サブディレクトリのみを持つ親にも README.md が要る",
      ["README.md", "a/b/README.md", "a/b/c.ts"],
      ["a"],
    ],
    [
      "深い階層の中間ディレクトリを全て検査する",
      ["README.md", "a/b/c/d.ts"],
      ["a", "a/b", "a/b/c"],
    ],
  ])("%s", (_name, files, expected) => {
    // Act
    const missing = findMissingReadmes(files);

    // Assert
    expect(missing).toEqual(expected);
  });

  test.each([
    ["readme.md（小文字）", "readme.md"],
    ["README.MD", "README.MD"],
    ["Readme.md", "Readme.md"],
    ["README.md.bak", "README.md.bak"],
  ])("%s は README.md と数えない", (_name, file) => {
    // Act
    const missing = findMissingReadmes([file]);

    // Assert
    expect(missing).toEqual(["."]);
  });

  test("子ディレクトリの README.md は親の README.md として数えない", () => {
    // Act
    const missing = findMissingReadmes(["src/README.md"]);

    // Assert
    expect(missing).toEqual(["."]);
  });
});

describe("findMissingReadmes: 除外ディレクトリ", () => {
  test.each([
    ["__tests__ 直下", ["README.md", "__tests__/a.test.ts"]],
    [
      "入れ子の __tests__",
      ["README.md", "src/README.md", "src/__tests__/a.ts"],
    ],
    [
      "__tests__ 配下の更に深い階層",
      ["README.md", "src/README.md", "src/__tests__/helpers/deep/h.ts"],
    ],
    ["__tests__ の下の任意の階層", ["README.md", "__tests__/x/y/z.ts"]],
    ["ルート直下の .opencode/", ["README.md", ".opencode/a.json"]],
    ["深い .opencode/", ["README.md", ".opencode/agents/x/y.md"]],
  ])("%s は検査対象にしない", (_name, files) => {
    // Act
    const missing = findMissingReadmes(files);

    // Assert
    expect(missing).toEqual([]);
  });

  test.each([
    [
      "除外配下のファイルでも非除外の祖先は「ファイルを含む」と数える",
      ["README.md", "src/__tests__/a.ts"],
      ["src"],
    ],
    ["ルート直下の __tests__ でもルートは対象", ["__tests__/a.ts"], ["."]],
    ["ルート直下の .opencode でもルートは対象", [".opencode/x.ts"], ["."]],
  ])("%s", (_name, files, expected) => {
    // Act
    const missing = findMissingReadmes(files);

    // Assert
    expect(missing).toEqual(expected);
  });

  test.each([
    [".opencodex/（前方一致の別名）", ".opencodex/a.json", [".opencodex"]],
    ["__tests__x/（前方一致の別名）", "__tests__x/a.ts", ["__tests__x"]],
    ["my__tests__/（部分一致の別名）", "my__tests__/a.ts", ["my__tests__"]],
    [
      "sub/.opencode/（ルート以外の .opencode）",
      "sub/.opencode/a.json",
      ["sub", "sub/.opencode"],
    ],
  ])("%s は除外されず検査される", (_name, file, expected) => {
    // Arrange
    const files = ["README.md", file];

    // Act
    const missing = findMissingReadmes(files);

    // Assert
    expect(missing).toEqual(expected);
  });
});

describe("findMissingReadmes: 出力順", () => {
  test("ソート済みで返し、重複を含まない", () => {
    // Arrange
    const files = ["z/a.ts", "z/b.ts", "b/a.ts", "a/b/c.ts", "a.ts"];

    // Act
    const missing = findMissingReadmes(files);

    // Assert
    expect(missing).toEqual([".", "a", "a/b", "b", "z"]);
  });

  test("並び順は JS の文字列順（a < a-b < a/b）", () => {
    // Act
    const missing = findMissingReadmes(["README.md", "a/x", "a-b/x", "a/b/x"]);

    // Assert
    expect(missing).toEqual(["a", "a-b", "a/b"]);
  });

  test("ルート（.）も特別扱いせず JS の文字列順で並ぶ（-x < . < A < _x）", () => {
    // Act
    const missing = findMissingReadmes(["_x/a.ts", "A/a.ts", "-x/a.ts"]);

    // Assert
    expect(missing).toEqual(["-x", ".", "A", "_x"]);
  });
});

describe("check-readme CLI", () => {
  test("全ディレクトリに README.md がある場合は valid の JSON を 1 行出力し exit 0", () => {
    withTempRepo((repo) => {
      // Arrange（ルートの README.md は initGitRepo がコミット済み）
      addTracked(repo, ["src/README.md", "src/a.ts"]);

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(0);
      expect(result.stdout.endsWith("\n")).toBe(true);
      expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toEqual({ valid: true, missing: [] });
    });
  });

  test("README.md が欠けるディレクトリがあれば invalid の JSON を出力し exit 1", () => {
    withTempRepo((repo) => {
      // Arrange
      addTracked(repo, ["src/a.ts", "docs/README.md", "docs/x.md"]);

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toEqual({
        valid: false,
        missing: ["src"],
      });
    });
  });

  test("引数でリポジトリルートを指定でき、cwd に依存しない", () => {
    withTempRepo((repo) => {
      withTempDir("check-readme-cwd-", (elsewhere) => {
        // Arrange
        addTracked(repo, ["lib/a.ts"]);

        // Act
        const result = runCli(elsewhere, [repo]);

        // Assert
        expect(result.status).toBe(1);
        expect(JSON.parse(result.stdout)).toEqual({
          valid: false,
          missing: ["lib"],
        });
      });
    });
  });

  test("untracked ファイルのディレクトリは検査しない", () => {
    withTempRepo((repo) => {
      // Arrange（ルートの README.md は initGitRepo がコミット済み）
      mkdirSync(join(repo, "scratch"));
      writeFileSync(join(repo, "scratch", "a.ts"), "x\n");

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ valid: true, missing: [] });
    });
  });

  test("git リポジトリ外では stderr にメッセージを出し exit 2、stdout は空", () => {
    withTempDir("check-readme-nonrepo-", (dir) => {
      // Act
      const result = runCli(dir);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });

  test("非 ASCII・空白を含むパスもクォートされずに検査される", () => {
    withTempRepo((repo) => {
      // Arrange
      addTracked(repo, ["README.md", "日本語 dir/a.ts"]);

      // Act
      const result = runCli(repo);

      // Assert
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toEqual({
        valid: false,
        missing: ["日本語 dir"],
      });
    });
  });

  test("存在しないリポジトリルートの指定は stderr にメッセージを出し exit 2、stdout は空", () => {
    withTempDir("check-readme-missing-", (dir) => {
      // Act
      const result = runCli(dir, [join(dir, "no-such-dir")]);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });

  test("未知のオプションは stderr にメッセージを出し exit 2、stdout は空", () => {
    withTempRepo((repo) => {
      // Act
      const result = runCli(repo, ["--bogus"]);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });

  test("引数が 2 つ以上の場合は stderr にメッセージを出し exit 2、stdout は空", () => {
    withTempRepo((repo) => {
      // Act
      const result = runCli(repo, [repo, repo]);

      // Assert
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr.length).toBeGreaterThan(0);
    });
  });
});

describe("リポジトリガード", () => {
  // tarball 展開など .git の無い checkout では git ls-files が使えないため skip
  test.skipIf(!existsSync(join(REPO_ROOT, ".git")))(
    "このリポジトリの全ディレクトリに README.md がある",
    () => {
      // Act
      const result = runCli(REPO_ROOT, [REPO_ROOT]);

      // Assert
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ valid: true, missing: [] });
    },
  );
});
