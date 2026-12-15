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
  checkRepoIndex,
  checkSlugsInContent,
  collectKnownSlugs,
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
    const knownSlugs = new Set(["naming-rule", "create-skill", "budget-rule"]);
    const content = [
      "# doc",
      "",
      "有効リンク: [[naming-rule]] と [[create-skill]]。",
      "無効リンク: [[unknown-rule]]。",
      "インライン例: `[[slug]]` や `[[link]]`、複数バッククォート `` [[nested]] `` や ```[[triple]]``` は無視される。",
      "非パスの補足括弧: [[budget-rule]]（最小集合・注意予算）。",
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
        line: 12,
        rule: "slug-unresolved",
        message: "未解決の相互リンクです: [[missing-after-fence]]",
      },
    ]);
  });
});

describe("collectKnownSlugs と汎用名除外", () => {
  test("README / SKILL / AGENT / RULE を knownSlugs から除外する", () => {
    withTempDir("check-slugs-", (dir) => {
      writeFixture(dir, "plugins/matagi/skills/my-skill/SKILL.md", "# s\n");
      writeFixture(dir, "plugins/matagi/agents/my-agent.md", "# a\n");
      writeFixture(dir, "plugins/matagi/shared-rules/ui/README.md", "# r\n");
      writeFixture(dir, "plugins/matagi/template/rules/RULE.md", "# rule\n");
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/a/a-rule.md",
        "# a-rule\n",
      );

      const slugs = collectKnownSlugs(dir);
      expect(slugs.has("a-rule")).toBe(true);
      expect(slugs.has("my-skill")).toBe(true);
      expect(slugs.has("my-agent")).toBe(true);
      expect(slugs.has("README")).toBe(false);
      expect(slugs.has("SKILL")).toBe(false);
      expect(slugs.has("AGENT")).toBe(false);
      expect(slugs.has("RULE")).toBe(false);
    });
  });
});

describe("slug-path-mismatch", () => {
  test("[[slug]]（path）の併記パス存在とファイル名一致を検査する", () => {
    withTempDir("check-slug-path-", (dir) => {
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/sev/severity-rule.md",
        "# sev\n",
      );
      writeFixture(dir, "plugins/matagi/skills/my-skill/SKILL.md", "# skill\n");
      writeFixture(
        dir,
        "plugins/matagi-kaji/shared-rules/h/harness-rule.md",
        "# h\n",
      );
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/other/other-rule.md",
        "# other\n",
      );
      writeFixture(
        dir,
        "plugins/matagi/shared-rules/doc.md",
        [
          "正常自プラグイン: [[severity-rule]]（`shared-rules/sev/severity-rule.md`）",
          "正常スキル: [[my-skill]]（skills/my-skill/SKILL.md）",
          "正常プラグイン跨ぎ: [[harness-rule]](`matagi-kaji/shared-rules/h/harness-rule.md`)",
          "存在しないパス: [[severity-rule]]（shared-rules/sev/missing.md）",
          "プラグイン跨ぎ接頭辞漏れ: [[harness-rule]]（shared-rules/h/harness-rule.md）",
          "slug不一致: [[severity-rule]]（shared-rules/other/other-rule.md）",
        ].join("\n"),
      );

      const violations = checkRepoIndex(dir).filter(
        (v) => v.file === "plugins/matagi/shared-rules/doc.md",
      );
      expect(violations).toEqual([
        {
          file: "plugins/matagi/shared-rules/doc.md",
          line: 4,
          rule: "slug-path-mismatch",
          message:
            "相互リンクの併記パスが存在しません: [[severity-rule]]（shared-rules/sev/missing.md）",
        },
        {
          file: "plugins/matagi/shared-rules/doc.md",
          line: 5,
          rule: "slug-path-mismatch",
          message:
            "相互リンクの併記パスが存在しません: [[harness-rule]]（shared-rules/h/harness-rule.md）",
        },
        {
          file: "plugins/matagi/shared-rules/doc.md",
          line: 6,
          rule: "slug-path-mismatch",
          message:
            "相互リンクの slug と併記パスのファイル名が一致しません: [[severity-rule]]（shared-rules/other/other-rule.md）",
        },
      ]);
    });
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

  test("ツリー記号を含む不正インデント行を違反として報告する（fail closed）", () => {
    withTempDir("check-arch-invalid-", (dir) => {
      mkdirSync(join(dir, "plugins/matagi"), { recursive: true });
      const archContent = [
        "## ディレクトリ構造",
        "```",
        "matagi/",
        "  ├── plugins/matagi/",
        "```",
      ].join("\n");

      const violations = checkArchitecturePaths(dir, archContent);
      expect(violations).toEqual([
        {
          file: "ARCHITECTURE.md",
          line: 4,
          rule: "architecture-tree-invalid",
          message:
            "ARCHITECTURE.md のツリー行の書式が不正です: ├── plugins/matagi/",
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

const countByFileRuleMessage = (
  items: ReadonlyArray<{ file: string; rule: string; message: string }>,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { file, rule, message } of items) {
    const key = `${file}\0${rule}\0${message}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe("リポジトリガード", () => {
  test.skipIf(!existsSync(join(REPO_ROOT, ".git")))(
    "このリポジトリの違反が (file, rule, message) の多重集合でベースラインと完全一致する",
    () => {
      const result = runCli(REPO_ROOT, [REPO_ROOT]);
      expect([0, 1]).toContain(result.status);
      expect(result.stderr).toBe("");
      const parsed = JSON.parse(result.stdout) as {
        valid: boolean;
        violations: Array<{
          file: string;
          line: number;
          rule: string;
          message: string;
        }>;
      };
      const baseline = JSON.parse(
        readFileSync(BASELINE_PATH, "utf8"),
      ) as Array<{
        file: string;
        rule: string;
        message: string;
      }>;
      expect(countByFileRuleMessage(parsed.violations)).toEqual(
        countByFileRuleMessage(baseline),
      );
    },
  );
});
