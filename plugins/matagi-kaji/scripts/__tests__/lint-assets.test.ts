// Run: vitest run scripts (plugins/matagi-kaji/ 配下)
//
// lint-assets.ts のテスト。スキル・エージェント資産の静的検査について、
// 純関数（フロントマター解析・行数計測・スキル/エージェント検査）と CLI の振る舞いを検証する。

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  countLines,
  lintAgentAsset,
  lintSkillAsset,
  parseFrontmatter,
} from "../lint-assets.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(TEST_DIR, "..", "lint-assets.ts");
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

describe("parseFrontmatter", () => {
  test("インライン値・クォート・複数行スカラー・コメントを解析できる", () => {
    const content = [
      "---",
      "name: my-skill",
      "description: >",
      "  1行目の説明。",
      "  2行目の説明。",
      '# when_to_use: "コメント行は無視される"',
      'when_to_use: "追加トリガー"',
      "---",
      "",
      "# 本文",
    ].join("\n");

    expect(parseFrontmatter(content)).toEqual({
      name: "my-skill",
      description: "1行目の説明。 2行目の説明。",
      when_to_use: "追加トリガー",
    });
  });

  test("CRLF のフロントマターを解析できる", () => {
    const content =
      "---\r\nname: crlf-skill\r\ndescription: 説明文\r\n---\r\n# body\r\n";

    expect(parseFrontmatter(content)).toEqual({
      name: "crlf-skill",
      description: "説明文",
    });
  });

  test("フロントマターが無い・閉じていない場合は null を返す", () => {
    expect(parseFrontmatter("# no frontmatter\n")).toBeNull();
    expect(parseFrontmatter("---\nname: unclosed\n")).toBeNull();
  });
});

describe("countLines", () => {
  test("LF / CRLF / 末尾改行ありなしを正しく数える", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb")).toBe(2);
    expect(countLines("a\r\nb\r\n")).toBe(2);
  });
});

describe("lintSkillAsset", () => {
  const validSkill =
    "---\nname: my-skill\ndescription: スキルの説明\n---\n\n# my-skill\n";

  test("規約に適合するスキルは違反なし", () => {
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: validSkill,
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(violations).toEqual([]);
  });

  test.each(["MySkill", "my_skill", "my--skill", "-my-skill", "my-skill-"])(
    "非 kebab-case のディレクトリ名 %s を検出する",
    (dirName) => {
      const content = `---\nname: ${dirName}\ndescription: 説明\n---\n`;
      const violations = lintSkillAsset({
        file: `plugins/matagi/skills/${dirName}/SKILL.md`,
        dirName,
        content,
        hasEvalsDir: false,
        hasEvalsReadme: false,
      });
      expect(violations.map((v) => v.rule)).toContain("naming-kebab-case");
    },
  );

  test("フロントマター欠落を検出する", () => {
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: "# no frontmatter\n",
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(violations.map((v) => v.rule)).toContain("frontmatter-missing");
  });

  test("name または description が空・欠落している場合を検出する", () => {
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: "---\nname: \n---\n",
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(
      violations.filter((v) => v.rule === "frontmatter-required"),
    ).toHaveLength(2);
  });

  test("name とディレクトリ名の不一致を検出する", () => {
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: "---\nname: other-skill\ndescription: 説明\n---\n",
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(violations.map((v) => v.rule)).toContain(
      "frontmatter-name-mismatch",
    );
  });

  test("description + when_to_use が 1536 文字以下なら適合、1537 文字以上で違反", () => {
    const okContent = `---\nname: my-skill\ndescription: ${"a".repeat(1500)}\nwhen_to_use: ${"b".repeat(36)}\n---\n`;
    expect(
      lintSkillAsset({
        file: "plugins/matagi/skills/my-skill/SKILL.md",
        dirName: "my-skill",
        content: okContent,
        hasEvalsDir: false,
        hasEvalsReadme: false,
      }),
    ).toEqual([]);

    const ngContent = `---\nname: my-skill\ndescription: ${"a".repeat(1500)}\nwhen_to_use: ${"b".repeat(37)}\n---\n`;
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: ngContent,
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(violations.map((v) => v.rule)).toContain("description-length");
  });

  test("499 行は適合、500 行は違反とする", () => {
    const header = "---\nname: my-skill\ndescription: 説明\n---\n";
    const okLines = `${header}${"line\n".repeat(495)}`;
    expect(countLines(okLines)).toBe(499);
    expect(
      lintSkillAsset({
        file: "plugins/matagi/skills/my-skill/SKILL.md",
        dirName: "my-skill",
        content: okLines,
        hasEvalsDir: false,
        hasEvalsReadme: false,
      }),
    ).toEqual([]);

    const ngLines = `${header}${"line\n".repeat(496)}`;
    expect(countLines(ngLines)).toBe(500);
    const violations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: ngLines,
      hasEvalsDir: false,
      hasEvalsReadme: false,
    });
    expect(violations.map((v) => v.rule)).toContain("skill-line-count");
  });

  test("evals/ があり README.md が無い場合を検出する", () => {
    const ngViolations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: validSkill,
      hasEvalsDir: true,
      hasEvalsReadme: false,
    });
    expect(ngViolations.map((v) => v.rule)).toContain("evals-readme-missing");

    const okViolations = lintSkillAsset({
      file: "plugins/matagi/skills/my-skill/SKILL.md",
      dirName: "my-skill",
      content: validSkill,
      hasEvalsDir: true,
      hasEvalsReadme: true,
    });
    expect(okViolations).toEqual([]);
  });
});

describe("lintAgentAsset", () => {
  test("規約に適合するエージェントは 500 行以上でも違反なし", () => {
    const content = `---\nname: code-reviewer\ndescription: レビュー役\n---\n${"line\n".repeat(510)}`;
    expect(
      lintAgentAsset({
        file: "plugins/matagi/agents/code-reviewer.md",
        fileStem: "code-reviewer",
        content,
      }),
    ).toEqual([]);
  });

  test("ファイル名と name 不一致・非 kebab-case を検出する", () => {
    const violations = lintAgentAsset({
      file: "plugins/matagi/agents/BadAgent.md",
      fileStem: "BadAgent",
      content: "---\nname: other-agent\ndescription: 説明\n---\n",
    });
    expect(violations.map((v) => v.rule)).toEqual([
      "naming-kebab-case",
      "frontmatter-name-mismatch",
    ]);
  });
});

describe("lint-assets CLI", () => {
  test("適合するスキル・エージェントのみのリポジトリでは exit 0 で valid: true の JSON を 1 行出力する", () => {
    withTempDir("lint-assets-ok-", (dir) => {
      writeFixture(
        dir,
        "plugins/sample/skills/good-skill/SKILL.md",
        "---\nname: good-skill\ndescription: 良いスキル\n---\n",
      );
      writeFixture(
        dir,
        "plugins/sample/skills/good-skill/evals/README.md",
        "# evals\n",
      );
      writeFixture(dir, "plugins/sample/agents/README.md", "# agents\n");
      writeFixture(
        dir,
        "plugins/sample/agents/good-reviewer.md",
        "---\nname: good-reviewer\ndescription: 良いレビュアー\n---\n",
      );

      const result = runCli(dir);

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout.endsWith("\n")).toBe(true);
      expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
      expect(JSON.parse(result.stdout)).toEqual({
        valid: true,
        violations: [],
      });
    });
  });

  test("違反がある場合は exit 1 で violations を含む JSON を出力する", () => {
    withTempDir("lint-assets-ng-", (dir) => {
      writeFixture(
        dir,
        "plugins/sample/skills/bad-skill/SKILL.md",
        "---\nname: wrong-name\ndescription: 説明\n---\n",
      );
      writeFixture(
        dir,
        "plugins/sample/skills/bad-skill/evals/evals.json",
        "{}\n",
      );

      const result = runCli(dir, [dir]);

      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const parsed = JSON.parse(result.stdout);
      expect(parsed.valid).toBe(false);
      expect(parsed.violations.map((v: { rule: string }) => v.rule)).toEqual([
        "evals-readme-missing",
        "frontmatter-name-mismatch",
      ]);
    });
  });

  test("単一スキルファイルまたはスキルディレクトリを引数に指定して検査できる", () => {
    withTempDir("lint-assets-single-", (dir) => {
      const skillFile = writeFixture(
        dir,
        "plugins/sample/skills/one-skill/SKILL.md",
        "---\nname: one-skill\ndescription: 単体検査\n---\n",
      );
      const skillDir = dirname(skillFile);

      expect(runCli(dir, [skillFile]).status).toBe(0);
      expect(runCli(dir, [skillDir]).status).toBe(0);
    });
  });

  test("未知のオプション・存在しないパスは stderr にメッセージを出し exit 2、stdout は空", () => {
    withTempDir("lint-assets-err-", (dir) => {
      const optRes = runCli(dir, ["--unknown"]);
      expect(optRes.status).toBe(2);
      expect(optRes.stdout).toBe("");
      expect(optRes.stderr.length).toBeGreaterThan(0);

      const missingRes = runCli(dir, [join(dir, "no-such-path")]);
      expect(missingRes.status).toBe(2);
      expect(missingRes.stdout).toBe("");
      expect(missingRes.stderr.length).toBeGreaterThan(0);
    });
  });
});

describe("リポジトリガード", () => {
  test.skipIf(!existsSync(join(REPO_ROOT, ".git")))(
    "このリポジトリの全スキル・エージェント資産が静的検査を通る",
    () => {
      const result = runCli(REPO_ROOT, [REPO_ROOT]);

      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        valid: true,
        violations: [],
      });
    },
  );
});
