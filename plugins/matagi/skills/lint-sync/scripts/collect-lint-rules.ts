#!/usr/bin/env -S node --experimental-strip-types
/**
 * lint-sync スキル用の機械収集スクリプト。
 * coding-lint-rule.md / test-lint-rule.md の表・箇条書きから ESLint / Stylelint / Biome ルール名を抽出し、
 * 対象プロダクトの package.json（依存・lint scripts）と既存設定ファイル・未出現候補を JSON 1行で返す。
 * （どのルールを採用するか・overrides 解釈・diff 作成の判断はスキル側が行う。
 *  missingCandidates はテキスト上の未出現候補のみであり、コメントアウト・"off"・overrides 局所設定は除外されない）
 *
 * 使い方:
 *   node --experimental-strip-types collect-lint-rules.ts --rules <rule.md...> [--project <dir>]
 * 終了コード: 0 = 収集成功 / 2 = 引数・I/O・JSON 構文エラー（stderr のみ出力）
 */

import { readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDirectRun } from "../../../scripts/is-direct-run.ts";

export type ParsedLintRuleEntry = {
  source: string;
  section: string;
  description: string;
  eslintRules: string[];
  stylelintRules: string[];
  biomeRules: string[];
};

export type LintRuleSummary = {
  eslintRules: string[];
  stylelintRules: string[];
  biomeRules: string[];
};

export type DetectedStack = {
  typescript: boolean;
  react: boolean;
  jest: boolean;
  vitest: boolean;
  eslint: boolean;
  stylelint: boolean;
  biome: boolean;
};

export type ProjectLintInfo = {
  root: string;
  packageJsonFound: boolean;
  detectedStack: DetectedStack;
  lintScripts: Record<string, string>;
  configs: {
    eslint: string[];
    stylelint: string[];
    biome: string[];
  };
  missingCandidates: {
    eslint: string[];
    stylelint: string[];
    biome: string[];
  };
};

type CliIo = {
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
};

const CLI_ARGV_START_INDEX = 2;
const OPEN_FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})\s*$/;
const HEADING_PATTERN = /^#{2,6}\s+(.+?)\s*$/;
const BULLET_ARROW_PATTERN = /^\s*-\s+(.+?)\s*→\s*(.+)$/;
const TABLE_SEPARATOR_CELL_PATTERN = /^:?-{3,}:?$/;
const INLINE_CODE_PATTERN = /`([^`]+)`/g;
const ESLINT_RULE_PATTERN =
  /^(?:@[a-z0-9-]+\/)?[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)?$/;
const ESLINT_PACKAGE_PATTERN = /(?:^|\/)eslint-(?:plugin|config)(?:-|$)/;
const BIOME_RULE_PATTERN = /^[a-z][a-z0-9]*\.[a-z][A-Za-z0-9]+$/;
const STYLELINT_RULE_PATTERN = /^(?:[a-z0-9-]+\/)?[a-z][a-z0-9-]+$/;
const STYLELINT_PACKAGE_PATTERN = /(?:^|\/)stylelint-(?:plugin|config)(?:-|$)/;
const LINT_SCRIPT_KEY_PATTERN = /lint|biome/i;
const LINT_SCRIPT_CMD_PATTERN =
  /\b(?:eslint|stylelint)\b|\bbiome\s+(?:lint|check|ci)\b/i;
const BIOME_PREFIX_PATTERN = /^Biome\s*[:：]/i;
const STYLELINT_PREFIX_PATTERN = /^Stylelint\s*[:：]/i;
const REGEXP_SPECIAL_CHARS = /[.*+?^${}()|[\]\\]/g;
const UTF8_BOM = "\uFEFF";

const ESLINT_CONFIG_CANDIDATES = [
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.mjs",
  ".eslintrc.json",
  ".eslintrc.yaml",
  ".eslintrc.yml",
  "eslint.config.js",
  "eslint.config.cjs",
  "eslint.config.mjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
];

const STYLELINT_CONFIG_CANDIDATES = [
  ".stylelintrc",
  ".stylelintrc.js",
  ".stylelintrc.cjs",
  ".stylelintrc.mjs",
  ".stylelintrc.json",
  ".stylelintrc.yaml",
  ".stylelintrc.yml",
  "stylelint.config.js",
  "stylelint.config.cjs",
  "stylelint.config.mjs",
  "stylelint.config.ts",
];

const BIOME_CONFIG_CANDIDATES = ["biome.json", "biome.jsonc"];

const compareCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const uniqueSorted = (items: string[]): string[] =>
  [...new Set(items)].sort(compareCodePoint);

const stripBom = (text: string): string =>
  text.startsWith(UTF8_BOM) ? text.slice(1) : text;

const escapeRegExp = (text: string): string =>
  text.replace(REGEXP_SPECIAL_CHARS, "\\$&");

/** 全角・半角括弧の内側（オプション例や注記）を取り除いてルール名だけ抽出しやすくする */
const stripParenthetical = (text: string): string => {
  let result = "";
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "（" || ch === "(") {
      depth += 1;
      continue;
    }
    if ((ch === "）" || ch === ")") && depth > 0) {
      depth -= 1;
      continue;
    }
    if (depth === 0) {
      result += ch;
    }
  }
  return result;
};

const extractInlineCodes = (text: string): string[] => {
  const cleaned = stripParenthetical(text);
  const codes: string[] = [];
  for (const match of cleaned.matchAll(INLINE_CODE_PATTERN)) {
    const code = match[1]?.trim();
    if (code) {
      codes.push(code);
    }
  }
  return codes;
};

const filterEslintRules = (codes: string[]): string[] =>
  uniqueSorted(
    codes.filter(
      (code) =>
        !ESLINT_PACKAGE_PATTERN.test(code) && ESLINT_RULE_PATTERN.test(code),
    ),
  );

const filterBiomeRules = (codes: string[]): string[] =>
  uniqueSorted(codes.filter((code) => BIOME_RULE_PATTERN.test(code)));

const filterStylelintRules = (codes: string[]): string[] =>
  uniqueSorted(
    codes.filter(
      (code) =>
        !STYLELINT_PACKAGE_PATTERN.test(code) &&
        STYLELINT_RULE_PATTERN.test(code),
    ),
  );

const splitTableRow = (line: string): string[] => {
  const trimmed = line.trim();
  const withoutOuter = trimmed.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < withoutOuter.length; i += 1) {
    const ch = withoutOuter[i];
    if (ch === "\\" && withoutOuter[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
};

const isTableSeparator = (cells: string[]): boolean =>
  cells.length > 0 &&
  cells.every((cell) => TABLE_SEPARATOR_CELL_PATTERN.test(cell));

export const parseLintRuleMarkdown = (
  markdown: string,
  sourceName: string,
): ParsedLintRuleEntry[] => {
  const entries: ParsedLintRuleEntry[] = [];
  const lines = stripBom(markdown).replace(/\r\n/g, "\n").split("\n");
  let currentSection = "";
  let activeFenceChar = "";
  let activeFenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    if (activeFenceChar !== "") {
      const closeMatch = CLOSE_FENCE_PATTERN.exec(line);
      if (closeMatch !== null) {
        const marker = closeMatch[1] ?? "";
        if (marker[0] === activeFenceChar && marker.length >= activeFenceLen) {
          activeFenceChar = "";
          activeFenceLen = 0;
        }
      }
      continue;
    }

    const openMatch = OPEN_FENCE_PATTERN.exec(line);
    if (openMatch !== null) {
      const marker = openMatch[1] ?? "";
      const info = openMatch[2] ?? "";
      const ch = marker[0] ?? "";
      if (ch === "~" || !info.includes("`")) {
        activeFenceChar = ch;
        activeFenceLen = marker.length;
        continue;
      }
    }

    const headingMatch = HEADING_PATTERN.exec(line);
    if (headingMatch !== null) {
      currentSection = headingMatch[1] ?? "";
      continue;
    }

    // Markdown テーブル
    if (line.trim().startsWith("|") && i + 1 < lines.length) {
      const headerCells = splitTableRow(line);
      const sepCells = splitTableRow(lines[i + 1] ?? "");
      if (isTableSeparator(sepCells)) {
        const eslintCol = headerCells.findIndex((c) => /ESLint/i.test(c));
        const stylelintCol = headerCells.findIndex((c) => /Stylelint/i.test(c));
        const biomeCol = headerCells.findIndex((c) => /Biome/i.test(c));

        i += 2;
        while (i < lines.length && (lines[i] ?? "").trim().startsWith("|")) {
          const cells = splitTableRow(lines[i] ?? "");
          const eslintRules =
            eslintCol >= 0
              ? filterEslintRules(extractInlineCodes(cells[eslintCol] ?? ""))
              : [];
          const stylelintRules =
            stylelintCol >= 0
              ? filterStylelintRules(
                  extractInlineCodes(cells[stylelintCol] ?? ""),
                )
              : [];
          const biomeRules =
            biomeCol >= 0
              ? filterBiomeRules(extractInlineCodes(cells[biomeCol] ?? ""))
              : [];

          if (
            eslintRules.length > 0 ||
            stylelintRules.length > 0 ||
            biomeRules.length > 0
          ) {
            const descParts = cells
              .filter(
                (_, idx) =>
                  idx !== eslintCol && idx !== stylelintCol && idx !== biomeCol,
              )
              .filter((c) => c.length > 0);
            entries.push({
              source: sourceName,
              section: currentSection,
              description: descParts.join(": "),
              eslintRules,
              stylelintRules,
              biomeRules,
            });
          }
          i += 1;
        }
        i -= 1;
        continue;
      }
    }

    // 箇条書き（- 規則 → 対応ルール）
    const bulletMatch = BULLET_ARROW_PATTERN.exec(line);
    if (bulletMatch !== null) {
      const description = (bulletMatch[1] ?? "").trim();
      const rightSide = stripParenthetical(bulletMatch[2] ?? "");
      const parts = rightSide.split("／").map((p) => p.trim());

      const eslintCodes: string[] = [];
      const stylelintCodes: string[] = [];
      const biomeCodes: string[] = [];

      for (const part of parts) {
        if (BIOME_PREFIX_PATTERN.test(part)) {
          biomeCodes.push(...extractInlineCodes(part));
        } else if (STYLELINT_PREFIX_PATTERN.test(part)) {
          stylelintCodes.push(...extractInlineCodes(part));
        } else {
          eslintCodes.push(...extractInlineCodes(part));
        }
      }

      const eslintRules = filterEslintRules(eslintCodes);
      const stylelintRules = filterStylelintRules(stylelintCodes);
      const biomeRules = filterBiomeRules(biomeCodes);

      if (
        eslintRules.length > 0 ||
        stylelintRules.length > 0 ||
        biomeRules.length > 0
      ) {
        entries.push({
          source: sourceName,
          section: currentSection,
          description,
          eslintRules,
          stylelintRules,
          biomeRules,
        });
      }
    }
  }

  return entries;
};

const isExistingFile = (filePath: string): boolean => {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const findExistingFiles = (root: string, candidates: string[]): string[] =>
  candidates.filter((rel) => isExistingFile(join(root, rel)));

const readConcatenatedConfigs = (root: string, files: string[]): string =>
  files
    .map((rel) => stripBom(readFileSync(join(root, rel), "utf8")))
    .join("\n");

const hasBoundedRuleToken = (configText: string, rule: string): boolean => {
  const pattern = new RegExp(
    `(?<![@A-Za-z0-9_/-])${escapeRegExp(rule)}(?![A-Za-z0-9_/-])`,
  );
  return pattern.test(configText);
};

const isBiomeRulePresent = (configText: string, biomeRule: string): boolean => {
  const parts = biomeRule.split(".");
  const ruleName = parts[parts.length - 1] ?? biomeRule;
  const fullPattern = new RegExp(
    `(?<![A-Za-z0-9_.])${escapeRegExp(biomeRule)}(?![A-Za-z0-9_.])`,
  );
  return fullPattern.test(configText) || configText.includes(`"${ruleName}"`);
};

export const collectProjectInfo = (
  projectRoot: string,
  summary: LintRuleSummary,
): ProjectLintInfo => {
  const resolvedRoot = resolve(projectRoot);
  const pkgPath = join(resolvedRoot, "package.json");
  let packageJsonFound = false;
  const detectedStack: DetectedStack = {
    typescript: false,
    react: false,
    jest: false,
    vitest: false,
    eslint: false,
    stylelint: false,
    biome: false,
  };
  const lintScripts: Record<string, string> = {};

  if (isExistingFile(pkgPath)) {
    packageJsonFound = true;
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripBom(readFileSync(pkgPath, "utf8")));
    } catch (err) {
      throw new Error(
        `package.json の JSON 構文が不正です: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      throw new Error(
        "package.json のトップレベルは JSON オブジェクトである必要があります",
      );
    }

    const pkg = parsed as Record<string, unknown>;
    const allDeps = new Set<string>();
    for (const depField of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
    ]) {
      const section = pkg[depField];
      if (
        section !== null &&
        typeof section === "object" &&
        !Array.isArray(section)
      ) {
        for (const key of Object.keys(section as Record<string, unknown>)) {
          allDeps.add(key);
        }
      }
    }
    detectedStack.typescript = allDeps.has("typescript");
    detectedStack.react =
      allDeps.has("react") || allDeps.has("react-dom") || allDeps.has("next");
    detectedStack.jest = allDeps.has("jest") || allDeps.has("@types/jest");
    detectedStack.vitest = allDeps.has("vitest");
    detectedStack.eslint = allDeps.has("eslint");
    detectedStack.stylelint = allDeps.has("stylelint");
    detectedStack.biome = allDeps.has("@biomejs/biome");

    const scripts = pkg.scripts;
    if (
      scripts !== null &&
      typeof scripts === "object" &&
      !Array.isArray(scripts)
    ) {
      for (const key of Object.keys(scripts as Record<string, unknown>).sort(
        compareCodePoint,
      )) {
        const val = (scripts as Record<string, unknown>)[key];
        if (
          typeof val === "string" &&
          (LINT_SCRIPT_KEY_PATTERN.test(key) ||
            LINT_SCRIPT_CMD_PATTERN.test(val))
        ) {
          lintScripts[key] = val;
        }
      }
    }
  }

  const eslintConfigs = findExistingFiles(
    resolvedRoot,
    ESLINT_CONFIG_CANDIDATES,
  );
  const stylelintConfigs = findExistingFiles(
    resolvedRoot,
    STYLELINT_CONFIG_CANDIDATES,
  );
  const biomeConfigs = findExistingFiles(resolvedRoot, BIOME_CONFIG_CANDIDATES);

  const eslintContent = readConcatenatedConfigs(resolvedRoot, eslintConfigs);
  const stylelintContent = readConcatenatedConfigs(
    resolvedRoot,
    stylelintConfigs,
  );
  const biomeContent = readConcatenatedConfigs(resolvedRoot, biomeConfigs);

  return {
    root: resolvedRoot,
    packageJsonFound,
    detectedStack,
    lintScripts,
    configs: {
      eslint: eslintConfigs,
      stylelint: stylelintConfigs,
      biome: biomeConfigs,
    },
    missingCandidates: {
      eslint:
        eslintConfigs.length > 0
          ? summary.eslintRules.filter(
              (r) => !hasBoundedRuleToken(eslintContent, r),
            )
          : [],
      stylelint:
        stylelintConfigs.length > 0
          ? summary.stylelintRules.filter(
              (r) => !hasBoundedRuleToken(stylelintContent, r),
            )
          : [],
      biome:
        biomeConfigs.length > 0
          ? summary.biomeRules.filter(
              (r) => !isBiomeRulePresent(biomeContent, r),
            )
          : [],
    },
  };
};

export const runCli = (args: string[], io: CliIo = {}): number => {
  const writeStdout =
    io.writeStdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr =
    io.writeStderr ?? ((s: string) => process.stderr.write(s));

  const ruleFiles: string[] = [];
  let projectDir = process.cwd();
  let hasProjectOpt = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--rules") {
      let consumed = 0;
      while (i + 1 < args.length && !(args[i + 1] ?? "").startsWith("-")) {
        ruleFiles.push(args[i + 1] ?? "");
        i += 1;
        consumed += 1;
      }
      if (consumed === 0) {
        writeStderr(
          "error: --rules には1つ以上のルールファイルを指定してください\n",
        );
        return 2;
      }
      continue;
    }
    if (arg === "--project") {
      if (hasProjectOpt) {
        writeStderr("error: --project は複数回指定できません\n");
        return 2;
      }
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        writeStderr(
          "error: --project にはディレクトリパスを指定してください\n",
        );
        return 2;
      }
      projectDir = next;
      hasProjectOpt = true;
      i += 1;
      continue;
    }
    writeStderr(`error: 未知の引数です: ${arg}\n`);
    return 2;
  }

  if (ruleFiles.length === 0) {
    writeStderr("error: --rules でルールファイルを1つ以上指定してください\n");
    return 2;
  }

  const allEntries: ParsedLintRuleEntry[] = [];
  for (const file of ruleFiles) {
    try {
      const content = readFileSync(file, "utf8");
      allEntries.push(...parseLintRuleMarkdown(content, basename(file)));
    } catch (err) {
      writeStderr(
        `error: ルールファイルを読み込めません (${file}): ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 2;
    }
  }

  const summary: LintRuleSummary = {
    eslintRules: uniqueSorted(allEntries.flatMap((e) => e.eslintRules)),
    stylelintRules: uniqueSorted(allEntries.flatMap((e) => e.stylelintRules)),
    biomeRules: uniqueSorted(allEntries.flatMap((e) => e.biomeRules)),
  };

  let isProjectDir = false;
  try {
    isProjectDir = statSync(projectDir).isDirectory();
  } catch {
    isProjectDir = false;
  }
  if (!isProjectDir) {
    writeStderr(
      `error: --project のディレクトリが存在しません: ${projectDir}\n`,
    );
    return 2;
  }

  let project: ProjectLintInfo;
  try {
    project = collectProjectInfo(projectDir, summary);
  } catch (err) {
    writeStderr(
      `error: プロジェクト情報の収集に失敗しました: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }

  writeStdout(`${JSON.stringify({ rules: allEntries, summary, project })}\n`);
  return 0;
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(CLI_ARGV_START_INDEX));
}
