import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  collectProjectInfo,
  parseLintRuleMarkdown,
  runCli,
} from "../collect-lint-rules.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(THIS_DIR, "..", "collect-lint-rules.ts");
const SHARED_CONVENTIONS_DIR = resolve(
  THIS_DIR,
  "..",
  "..",
  "..",
  "..",
  "shared-rules",
  "coding-conventions",
);
const CODING_LINT_RULE_PATH = join(
  SHARED_CONVENTIONS_DIR,
  "coding-lint-rule.md",
);
const TEST_LINT_RULE_PATH = join(SHARED_CONVENTIONS_DIR, "test-lint-rule.md");

const runScript = (args: string[]) =>
  spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT_PATH, ...args],
    { encoding: "utf8" },
  );

const withTempDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "matagi-lint-sync-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("parseLintRuleMarkdown", () => {
  test("実リポジトリの coding-lint-rule.md から ESLint / Biome ルールを漏れなく抽出できる", () => {
    const content = readFileSync(CODING_LINT_RULE_PATH, "utf8");
    const entries = parseLintRuleMarkdown(content, "coding-lint-rule.md");

    const eslintSet = new Set(entries.flatMap((e) => e.eslintRules));
    const biomeSet = new Set(entries.flatMap((e) => e.biomeRules));
    const stylelintSet = new Set(entries.flatMap((e) => e.stylelintRules));

    expect([...eslintSet].sort()).toStrictEqual([
      "@typescript-eslint/consistent-type-definitions",
      "@typescript-eslint/naming-convention",
      "@typescript-eslint/no-explicit-any",
      "@typescript-eslint/no-magic-numbers",
      "func-style",
      "import/no-default-export",
      "no-magic-numbers",
      "unicorn/filename-case",
    ]);
    expect([...biomeSet].sort()).toStrictEqual([
      "complexity.useArrowFunction",
      "style.noDefaultExport",
      "style.useFilenamingConvention",
      "style.useNamingConvention",
      "suspicious.noExplicitAny",
    ]);
    expect([...stylelintSet]).toStrictEqual([]);
  });

  test("実リポジトリの test-lint-rule.md から ESLint / Biome ルールを漏れなく抽出できる", () => {
    const content = readFileSync(TEST_LINT_RULE_PATH, "utf8");
    const entries = parseLintRuleMarkdown(content, "test-lint-rule.md");

    const eslintSet = new Set(entries.flatMap((e) => e.eslintRules));
    const biomeSet = new Set(entries.flatMap((e) => e.biomeRules));

    expect([...eslintSet].sort()).toStrictEqual([
      "@typescript-eslint/naming-convention",
      "jest/consistent-test-it",
      "jest/max-nested-describe",
      "jest/prefer-strict-equal",
      "max-lines",
    ]);
    expect([...biomeSet].sort()).toStrictEqual([
      "complexity.noExcessiveNestedTestSuites",
      "style.useNamingConvention",
    ]);
  });

  test("括弧内スラッシュ・全角コロン・a11y グループ・プラグイン/config 除外・コードフェンス・BOM/CRLF を正しく処理する", () => {
    const md = [
      "\uFEFF# Sample",
      "````md",
      "```ts",
      "- `nested` → `fake/nested`",
      "```",
      "````",
      "~~~md",
      "- `tilde` → `fake/tilde`",
      "~~~",
      "## Stylelint",
      "| 対象 | 規則 | Stylelint | Biome |",
      "|---|---|---|---|",
      "| 色 \\| 境界 | hex | `color-no-invalid-hex` | `a11y.useAltText` |",
      "- 色指定 → Stylelint：`color-named`（`severity: 'error'`）",
      "- 括弧内スラッシュ → `func-style`（`declaration`／`expression`）／ Biome：`a11y.useButtonType`",
      "- プラグインと数値除外 → `@vitest/eslint-plugin` `eslint-config-prettier` `1` `foo/bar-baz`",
      "- 未対応項目 → 対応ルールなし ／ Biome: 対応ルールなし",
    ].join("\r\n");

    const entries = parseLintRuleMarkdown(md, "sample.md");
    expect(entries).toStrictEqual([
      {
        source: "sample.md",
        section: "Stylelint",
        description: "色 | 境界: hex",
        eslintRules: [],
        stylelintRules: ["color-no-invalid-hex"],
        biomeRules: ["a11y.useAltText"],
      },
      {
        source: "sample.md",
        section: "Stylelint",
        description: "色指定",
        eslintRules: [],
        stylelintRules: ["color-named"],
        biomeRules: [],
      },
      {
        source: "sample.md",
        section: "Stylelint",
        description: "括弧内スラッシュ",
        eslintRules: ["func-style"],
        stylelintRules: [],
        biomeRules: ["a11y.useButtonType"],
      },
      {
        source: "sample.md",
        section: "Stylelint",
        description: "プラグインと数値除外",
        eslintRules: ["foo/bar-baz"],
        stylelintRules: [],
        biomeRules: [],
      },
    ]);
  });
});

describe("collectProjectInfo", () => {
  test("package.json・設定ファイル・境界付き未出現候補（部分一致衝突の回避含む）を収集できる", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "package.json"),
        `\uFEFF${JSON.stringify({
          scripts: {
            lint: "eslint .",
            check: "biome check .",
            test: "vitest",
          },
          dependencies: { react: "^19.0.0" },
          devDependencies: {
            typescript: "^5.8.0",
            vitest: "^3.0.0",
            eslint: "^9.0.0",
            stylelint: "^16.0.0",
            "@biomejs/biome": "^2.0.0",
          },
          peerDependencies: { jest: "^29.0.0" },
        })}`,
      );
      writeFileSync(
        join(dir, "eslint.config.mjs"),
        [
          "export default [{ rules: {",
          '  "@typescript-eslint/no-explicit-any": "error",',
          '  "@typescript-eslint/no-magic-numbers": "warn",',
          '  "max-lines-per-function": ["warn", 50],',
          "} }];",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, ".stylelintrc.json"),
        JSON.stringify({ rules: { "color-named-extra": true } }),
      );
      writeFileSync(
        join(dir, "biome.jsonc"),
        '{\n  "linter": { "rules": { "suspicious": { "noExplicitAny": "error" } } }\n}\n',
      );
      // 同名のディレクトリは設定ファイルとして誤検出しない
      mkdirSync(join(dir, "biome.json"));

      const info = collectProjectInfo(dir, {
        eslintRules: [
          "@typescript-eslint/no-explicit-any",
          "@typescript-eslint/no-magic-numbers",
          "no-magic-numbers",
          "max-lines",
          "func-style",
        ],
        stylelintRules: ["color-named", "color-named-extra"],
        biomeRules: ["suspicious.noExplicitAny", "style.noDefaultExport"],
      });

      expect(info.packageJsonFound).toBe(true);
      expect(info.detectedStack).toStrictEqual({
        typescript: true,
        react: true,
        jest: true,
        vitest: true,
        eslint: true,
        stylelint: true,
        biome: true,
      });
      expect(info.lintScripts).toStrictEqual({
        check: "biome check .",
        lint: "eslint .",
      });
      expect(info.configs).toStrictEqual({
        eslint: ["eslint.config.mjs"],
        stylelint: [".stylelintrc.json"],
        biome: ["biome.jsonc"],
      });
      // max-lines-per-function や @typescript-eslint/no-magic-numbers に部分一致で隠れないこと
      expect(info.missingCandidates.eslint).toStrictEqual([
        "no-magic-numbers",
        "max-lines",
        "func-style",
      ]);
      expect(info.missingCandidates.stylelint).toStrictEqual(["color-named"]);
      expect(info.missingCandidates.biome).toStrictEqual([
        "style.noDefaultExport",
      ]);
    });
  });

  test("package.json や設定ファイルが無いディレクトリでも決定論的に空結果を返す", () => {
    withTempDir((dir) => {
      const info = collectProjectInfo(dir, {
        eslintRules: ["func-style"],
        stylelintRules: [],
        biomeRules: ["style.noDefaultExport"],
      });
      expect(info.packageJsonFound).toBe(false);
      expect(info.configs).toStrictEqual({
        eslint: [],
        stylelint: [],
        biome: [],
      });
      expect(info.missingCandidates).toStrictEqual({
        eslint: [],
        stylelint: [],
        biome: [],
      });
    });
  });

  test("トップレベルが配列や null の package.json はエラーにする", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "package.json"), "[]");
      expect(() =>
        collectProjectInfo(dir, {
          eslintRules: [],
          stylelintRules: [],
          biomeRules: [],
        }),
      ).toThrow("オブジェクト");
    });
  });
});

describe("CLI プロセス実行", () => {
  test("実リポジトリのルールファイルとプロジェクトに対して exit 0 + JSON 1行を返す", () => {
    const projectDir = resolve(THIS_DIR, "..", "..", "..", "..");
    const res = runScript([
      "--rules",
      CODING_LINT_RULE_PATH,
      "--rules",
      TEST_LINT_RULE_PATH,
      "--project",
      projectDir,
    ]);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.stdout.endsWith("\n")).toBe(true);
    expect(res.stdout.trimEnd().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(res.stdout.trim());
    expect(parsed.summary.eslintRules.length).toBeGreaterThan(0);
    expect(parsed.summary.biomeRules.length).toBeGreaterThan(0);
    expect(parsed.project.configs.biome).toContain("biome.json");
  });

  test("--project 省略時はカレントディレクトリを対象にする", () => {
    let stdout = "";
    const code = runCli(["--rules", CODING_LINT_RULE_PATH], {
      writeStdout: (s) => {
        stdout += s;
      },
      writeStderr: () => {},
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout.trim()).project.root).toBe(resolve(process.cwd()));
  });

  test.each([
    [[]],
    [["--unknown"]],
    [["--rules"]],
    [["--rules", "/nonexistent/rule.md"]],
    [["--rules", SHARED_CONVENTIONS_DIR]],
    [["--rules", CODING_LINT_RULE_PATH, "--project"]],
    [["--rules", CODING_LINT_RULE_PATH, "--project", "/nonexistent/project"]],
    [["--rules", CODING_LINT_RULE_PATH, "--project", CODING_LINT_RULE_PATH]],
    [
      [
        "--rules",
        CODING_LINT_RULE_PATH,
        "--project",
        SHARED_CONVENTIONS_DIR,
        "--project",
        SHARED_CONVENTIONS_DIR,
      ],
    ],
  ])("不正引数 %j は exit 2 + stderr のみ返す", (args) => {
    const res = runScript(args);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");
    expect(res.stderr.length).toBeGreaterThan(0);
  });

  test("不正な package.json があるプロジェクトは exit 2 を返す", () => {
    withTempDir((dir) => {
      writeFileSync(join(dir, "package.json"), "{ invalid json");
      let stdout = "";
      let stderr = "";
      const code = runCli(
        ["--rules", CODING_LINT_RULE_PATH, "--project", dir],
        {
          writeStdout: (s) => {
            stdout += s;
          },
          writeStderr: (s) => {
            stderr += s;
          },
        },
      );
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toContain("package.json");
    });
  });
});
