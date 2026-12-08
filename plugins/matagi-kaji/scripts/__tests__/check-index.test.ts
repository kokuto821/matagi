// Run: vitest run scripts (plugins/matagi-kaji/ 配下)
//
// check-index.ts のテスト。ルール索引・相互リンク・ARCHITECTURE ツリー検査について、
// 純関数・CLI（exit 0/1/2）・リポジトリガードを検証する。

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkArchitecturePaths,
  checkIndexSync,
  checkSlugsInContent,
  parseAgentsIndex,
  parseArchitectureTree,
} from "../check-index.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(TEST_DIR, "..", "check-index.ts");
const BASELINE_PATH = join(TEST_DIR, "..", "check-index-baseline.json");
const REPO_ROOT = join(TEST_DIR, "..", "..", "..", "..");

const runCli = (cwd: string, args: string[] = []) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });

const withTempDir = (prefix: string, fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const writeFixture = (
  base: string,
  relPath: string,
  content: string,
): string => {
  const fullPath = join(base, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
  return fullPath;
};

describe("parseAgentsIndex と index-missing / index-path-missing", () => {
  test("AGENTS.md の参照ルール索引を抽出し、存在確認と網羅確認を行う", () => {
    withTempDir("check-index-", (dir) => {
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/a/a-rule.md",
        "# a-rule\n",
      );
      writeFixture(
        dir,
        "plugins/matagi-kaji/shared-rules/b/b-rule.md",
        "# b-rule\n",
      );
      writeFixture(
        dir,
        "plugins/matagi-kaji/shared-rules/ctx/c-rule.md",
        "# c-rule\n",
      );
      const agentsContent = [
        "# repo",
        "",
        "### 参照ルール索引",
        "",
        "#### matagi",
        "",
        "| トピック | ルールファイル |",
        "|----------|--------------|",
        "| A | `plugins/matagi/shared-rules/a/a-rule.md` |",
        "| Missing | `plugins/matagi/shared-rules/missing/x-rule.md` |",
        "",
        "## 次のセクション",
        "| NotIndex | `not/a/rule.md` |",
      ].join("\n");
      writeFixture(dir, "AGENTS.md", agentsContent);

      const entries = parseAgentsIndex(agentsContent);
      expect(entries.map((e) => e.path)).toEqual([
        "plugins/matagi/shared-rules/a/a-rule.md",
        "plugins/matagi/shared-rules/missing/x-rule.md",
      ]);

      const exclusions = new Set([
        "plugins/matagi-kaji/shared-rules/ctx/c-rule.md",
      ]);
      const violations = checkIndexSync(dir, agentsContent, exclusions);
      expect(violations).toEqual([
        {
          file: "AGENTS.md",
          line: 10,
          rule: "index-path-missing",
          message:
            "索引に記載されたパスが存在しません: plugins/matagi/shared-rules/missing/x-rule.md",
        },
        {
          file: "AGENTS.md",
          line: 3,
          rule: "index-missing",
          message:
            "参照ルール索引に未登録です: plugins/matagi-kaji/shared-rules/b/b-rule.md",
        },
      ]);
    });
  });

  test("プラグイン相対パスも所属見出しに応じて解決する", () => {
    withTempDir("check-index-rel-", (dir) => {
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/a/a-rule.md",
        "# a-rule\n",
      );
      const agentsContent = [
        "### 参照ルール索引",
        "",
        "#### matagi（駆動開発系）",
        "| トピック | ルールファイル |",
        "|---|---|",
        "| A | `shared-rules/a/a-rule.md` |",
      ].join("\n");
      writeFixture(dir, "AGENTS.md", agentsContent);

      const violations = checkIndexSync(dir, agentsContent, new Set());
      expect(violations).toEqual([]);
    });
  });
});

describe("slug-unresolved", () => {
  test("[[slug]] が解決できない場合に違反を報告し、コードフェンスとインラインコードは無視する", () => {
    const knownSlugs = new Set(["naming-rule", "create-skill"]);
    const content = [
      "# doc",
      "",
      "有効リンク: [[naming-rule]] と [[create-skill]]。",
      "無効リンク: [[unknown-rule]]。",
      "インライン例: `[[slug]]` や `[[link]]` は無視される。",
      "",
      "```markdown",
      "フェンス内: [[also-ignored]]",
      "```",
      "",
      "フェンス外: [[missing-after-fence]]。",
    ].join("\n");

    const violations = checkSlugsInContent("doc.md", content, knownSlugs);
    expect(violations).toEqual([
      {
        file: "doc.md",
        line: 4,
        rule: "slug-unresolved",
        message: "未解決の相互リンクです: [[unknown-rule]]",
      },
      {
        file: "doc.md",
        line: 11,
        rule: "slug-unresolved",
        message: "未解決の相互リンクです: [[missing-after-fence]]",
      },
    ]);
  });
});

describe("architecture-path-missing", () => {
  test("ARCHITECTURE.md のディレクトリツリーからパスを抽出し、存在しないパスを報告する", () => {
    withTempDir("check-arch-", (dir) => {
      mkdirSync(join(dir, "plugins/matagi/skills"), { recursive: true });
      mkdirSync(join(dir, ".claude"), { recursive: true });

      const archContent = [
        "# アーキテクチャ",
        "",
        "## ディレクトリ構造",
        "",
        "```",
        "matagi/",
        "├── plugins/matagi/   ← 説明",
        "│   ├── skills/                 ← スキル",
        "│   └── rules/                  ← 存在しない",
        "└── .claude/                    ← 設定",
        "    └── rules → plugins/matagi/rules  ← symlink",
        "```",
      ].join("\n");

      const parsed = parseArchitectureTree(archContent);
      expect(parsed.map((p) => p.path)).toEqual([
        "plugins/matagi",
        "plugins/matagi/skills",
        "plugins/matagi/rules",
        ".claude",
        ".claude/rules",
      ]);

      const violations = checkArchitecturePaths(dir, archContent);
      expect(violations).toEqual([
        {
          file: "ARCHITECTURE.md",
          line: 9,
          rule: "architecture-path-missing",
          message:
            "ARCHITECTURE.md に記載されたパスが存在しません: plugins/matagi/rules",
        },
        {
          file: "ARCHITECTURE.md",
          line: 11,
          rule: "architecture-path-missing",
          message:
            "ARCHITECTURE.md に記載されたパスが存在しません: .claude/rules",
        },
      ]);
    });
  });
});

describe("CLI", () => {
  test("正常系・違反あり・引数エラーで exit 0 / 1 / 2 を返す", () => {
    withTempDir("check-index-cli-", (dir) => {
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/a/a-rule.md",
        "# a-rule\n",
      );
      writeFixture(
        dir,
        "AGENTS.md",
        [
          "### 参照ルール索引",
          "| トピック | ルールファイル |",
          "|---|---|",
          "| A | `plugins/matagi/shared-rules/a/a-rule.md` |",
        ].join("\n"),
      );
      writeFixture(
        dir,
        "ARCHITECTURE.md",
        [
          "## ディレクトリ構造",
          "```",
          "matagi/",
          "└── plugins/matagi/",
          "    └── shared-rules/",
          "```",
        ].join("\n"),
      );

      const ok = runCli(dir, []);
      expect(ok.status).toBe(0);
      expect(ok.stderr).toBe("");
      expect(JSON.parse(ok.stdout)).toEqual({ valid: true, violations: [] });

      writeFixture(
        dir,
        "plugins/matagi/shared-rules/a/extra-rule.md",
        "参照: [[no-such-slug]]\n",
      );
      const ng = runCli(dir, [dir]);
      expect(ng.status).toBe(1);
      expect(ng.stderr).toBe("");
      const parsed = JSON.parse(ng.stdout);
      expect(parsed.valid).toBe(false);
      expect(parsed.violations.map((v: { rule: string }) => v.rule)).toEqual([
        "index-missing",
        "slug-unresolved",
      ]);

      const err = runCli(dir, ["--bad-flag"]);
      expect(err.status).toBe(2);
      expect(err.stdout).toBe("");
      expect(err.stderr.length).toBeGreaterThan(0);

      const missingDir = runCli(dir, ["nonexistent-dir"]);
      expect(missingDir.status).toBe(2);
      expect(missingDir.stdout).toBe("");
      expect(missingDir.stderr.length).toBeGreaterThan(0);
    });
  });
});

const countByFileRule = (
  items: ReadonlyArray<{ file: string; rule: string }>,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { file, rule } of items) {
    const key = `${file}\0${rule}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe("リポジトリガード", () => {
  test.skipIf(!existsSync(join(REPO_ROOT, ".git")))(
    "このリポジトリの違反件数が (file, rule) ごとにベースラインと一致する",
    () => {
      const result = runCli(REPO_ROOT, [REPO_ROOT]);
      expect([0, 1]).toContain(result.status);
      expect(result.stderr).toBe("");
      const parsed = JSON.parse(result.stdout) as {
        valid: boolean;
        violations: Array<{ file: string; line: number; rule: string }>;
      };
      const baseline = JSON.parse(
        readFileSync(BASELINE_PATH, "utf8"),
      ) as Array<{
        file: string;
        rule: string;
      }>;
      expect(countByFileRule(parsed.violations)).toEqual(
        countByFileRule(baseline),
      );
    },
  );
});
