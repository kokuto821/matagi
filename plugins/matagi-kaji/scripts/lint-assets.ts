#!/usr/bin/env -S node --experimental-strip-types
/**
 * スキル・エージェント資産の静的検査。
 * plugins/* /skills/* /SKILL.md と plugins/* /agents/*.md（README.md 除く）を検査し、
 * JSON 1 行 { valid, violations } を標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types lint-assets.ts [<path>...]
 * 引数省略時は cwd をリポジトリルートとして検査する。
 * exit 0 = 違反なし / 1 = 違反あり / 2 = 引数・I/O エラー（stderr のみ、stdout は空）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isDirectRun } from "../../matagi/scripts/is-direct-run.ts";

export interface Violation {
  file: string;
  rule: string;
  message: string;
}

export interface LintResult {
  valid: boolean;
  violations: Violation[];
}

export interface SkillAssetInput {
  file: string;
  dirName: string;
  content: string;
  hasEvalsDir: boolean;
  hasEvalsReadme: boolean;
}

export interface AgentAssetInput {
  file: string;
  fileStem: string;
  content: string;
}

const KEBAB_CASE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_DESCRIPTION_TOTAL = 1536;
const MAX_SKILL_LINES = 500;
const FRONTMATTER_RE = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/;
const TOP_KEY_RE = /^([A-Za-z0-9_-]+):(.*)$/;
const BLOCK_SCALAR_RE = /^([>|])([-+])?(?:\s+#.*)?$/;
const LIST_ITEM_RE = /^\s*-\s+(.*)$/;
const FORBIDDEN_REVIEWER_TOOLS = new Set([
  "Edit",
  "Write",
  "NotebookEdit",
  "Agent",
]);

const unquoteInline = (raw: string): string => {
  const trimmed = raw.trim();
  const quotedMatch = trimmed.match(/^("[^"]*"|'[^']*')(?:\s+#.*)?$/);
  if (quotedMatch) {
    return quotedMatch[1].slice(1, -1);
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
};

const foldBlockLines = (lines: string[], indicator: string): string => {
  if (indicator === "|") {
    return lines.join("\n").trim();
  }
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line === "") {
      if (current.length > 0) {
        paragraphs.push(current.join(" "));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    paragraphs.push(current.join(" "));
  }
  return paragraphs.join("\n").trim();
};

/** YAML フロントマターのトップレベル文字列キーを抽出する。フロントマター不在時は null。 */
export const parseFrontmatter = (
  content: string,
): Record<string, string> | null => {
  const match = content.match(FRONTMATTER_RE);
  if (!match) {
    return null;
  }
  const lines = (match[1] ?? "").split(/\r?\n/);
  const result: Record<string, string> = {};

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "" || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const keyMatch = line.match(TOP_KEY_RE);
    if (!keyMatch) {
      i += 1;
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();
    const blockMatch = rest.match(BLOCK_SCALAR_RE);
    if (!blockMatch) {
      if (rest === "" || rest.startsWith("#")) {
        const listItems: string[] = [];
        let j = i + 1;
        while (j < lines.length) {
          const sub = lines[j];
          if (sub.trim() === "" || /^\s*#/.test(sub)) {
            j += 1;
            continue;
          }
          const itemMatch = sub.match(LIST_ITEM_RE);
          if (!itemMatch) {
            break;
          }
          const item = unquoteInline(itemMatch[1]);
          if (item !== "") {
            listItems.push(item);
          }
          j += 1;
        }
        if (listItems.length > 0) {
          result[key] = listItems.join(", ");
          i = j;
          continue;
        }
      }
      result[key] = unquoteInline(rest);
      i += 1;
      continue;
    }

    const indicator = blockMatch[1];
    const blockLines: string[] = [];
    let indent: number | null = null;
    i += 1;
    while (i < lines.length) {
      const sub = lines[i];
      if (sub.trim() === "") {
        blockLines.push("");
        i += 1;
        continue;
      }
      const leadingSpaces = sub.match(/^(\s+)/)?.[1].length ?? 0;
      if (leadingSpaces === 0) {
        break;
      }
      if (indent === null) {
        indent = leadingSpaces;
      }
      blockLines.push(sub.slice(Math.min(indent, leadingSpaces)));
      i += 1;
    }
    result[key] = foldBlockLines(blockLines, indicator);
  }

  return result;
};

/** テキストの行数を数える（末尾改行は空行として数えない）。 */
export const countLines = (content: string): number => {
  if (content === "") {
    return 0;
  }
  return content.replace(/\r?\n$/, "").split(/\r?\n/).length;
};

const lintCommonAsset = (
  file: string,
  expectedName: string,
  kindLabel: string,
  content: string,
): { violations: Violation[]; frontmatter: Record<string, string> | null } => {
  const violations: Violation[] = [];

  if (!KEBAB_CASE_RE.test(expectedName)) {
    violations.push({
      file,
      rule: "naming-kebab-case",
      message: `${kindLabel}名 "${expectedName}" が kebab-case ではありません`,
    });
  }

  const frontmatter = parseFrontmatter(content);
  if (frontmatter === null) {
    violations.push({
      file,
      rule: "frontmatter-missing",
      message: "YAML フロントマターがありません",
    });
    return { violations, frontmatter: null };
  }

  const name = (frontmatter.name ?? "").trim();
  const description = (frontmatter.description ?? "").trim();
  const whenToUse = (frontmatter.when_to_use ?? "").trim();

  if (name === "") {
    violations.push({
      file,
      rule: "frontmatter-required",
      message: "フロントマターに非空の name が必要です",
    });
  } else if (name !== expectedName) {
    violations.push({
      file,
      rule: "frontmatter-name-mismatch",
      message: `フロントマターの name ("${name}") が ${kindLabel}名 ("${expectedName}") と一致しません`,
    });
  }

  if (description === "") {
    violations.push({
      file,
      rule: "frontmatter-required",
      message: "フロントマターに非空の description が必要です",
    });
  }

  const totalLength = description.length + whenToUse.length;
  if (totalLength > MAX_DESCRIPTION_TOTAL) {
    violations.push({
      file,
      rule: "description-length",
      message: `description + when_to_use が ${totalLength} 文字で上限 ${MAX_DESCRIPTION_TOTAL} 文字を超えています`,
    });
  }

  return { violations, frontmatter };
};

/** スキル資産（SKILL.md）の静的検査を行う。純関数。 */
export const lintSkillAsset = (input: SkillAssetInput): Violation[] => {
  const { violations } = lintCommonAsset(
    input.file,
    input.dirName,
    "スキルディレクトリ",
    input.content,
  );

  const lines = countLines(input.content);
  if (lines >= MAX_SKILL_LINES) {
    violations.push({
      file: input.file,
      rule: "skill-line-count",
      message: `SKILL.md が ${lines} 行あり、${MAX_SKILL_LINES} 行未満の上限を超えています`,
    });
  }

  if (input.hasEvalsDir && !input.hasEvalsReadme) {
    violations.push({
      file: input.file,
      rule: "evals-readme-missing",
      message: "evals/ ディレクトリに README.md がありません",
    });
  }

  return violations;
};

const parseToolsList = (raw: string): string[] =>
  raw
    .trim()
    .replace(/^\[(.*)\]$/, "$1")
    .split(",")
    .map((entry) => entry.trim().replace(/^["']|["']$/g, ""))
    .filter((entry) => entry !== "");

/** エージェント資産（agents/*.md）の静的検査を行う。純関数。 */
export const lintAgentAsset = (input: AgentAssetInput): Violation[] => {
  const { violations, frontmatter } = lintCommonAsset(
    input.file,
    input.fileStem,
    "エージェントファイル",
    input.content,
  );

  if (!input.fileStem.endsWith("-reviewer") || frontmatter === null) {
    return violations;
  }

  const rawTools = (frontmatter.tools ?? "").trim();
  if (
    rawTools.startsWith("[") &&
    (!rawTools.endsWith("]") || rawTools.includes("\n"))
  ) {
    violations.push({
      file: input.file,
      rule: "reviewer-tools-format",
      message:
        "*-reviewer エージェントの tools に複数行のフロースタイル配列は使えません。1行（[Read, Grep]）またはブロックリスト（- Read）で記述してください",
    });
    return violations;
  }

  const tools = parseToolsList(rawTools);
  if (tools.length === 0) {
    violations.push({
      file: input.file,
      rule: "reviewer-tools-required",
      message:
        "*-reviewer エージェントのフロントマターには非空の tools が必要です",
    });
  } else {
    const forbidden = tools.filter((tool) =>
      FORBIDDEN_REVIEWER_TOOLS.has(tool),
    );
    if (forbidden.length > 0) {
      violations.push({
        file: input.file,
        rule: "reviewer-tools-forbidden",
        message: `*-reviewer エージェントの tools に編集・委譲系ツール (${forbidden.join(", ")}) を含めることはできません`,
      });
    }
  }

  return violations;
};

const toPosixRel = (base: string, target: string): string =>
  relative(base, target).split("\\").join("/") || basename(target);

const lintSkillFile = (skillFile: string, baseDir: string): Violation[] => {
  const absSkillFile = resolve(skillFile);
  const skillDir = dirname(absSkillFile);
  const evalsDir = join(skillDir, "evals");
  const hasEvalsDir = existsSync(evalsDir) && statSync(evalsDir).isDirectory();
  const hasEvalsReadme = hasEvalsDir && existsSync(join(evalsDir, "README.md"));
  return lintSkillAsset({
    file: toPosixRel(baseDir, absSkillFile),
    dirName: basename(skillDir),
    content: readFileSync(absSkillFile, "utf8"),
    hasEvalsDir,
    hasEvalsReadme,
  });
};

const lintAgentFile = (agentFile: string, baseDir: string): Violation[] => {
  const absAgentFile = resolve(agentFile);
  return lintAgentAsset({
    file: toPosixRel(baseDir, absAgentFile),
    fileStem: basename(absAgentFile, ".md"),
    content: readFileSync(absAgentFile, "utf8"),
  });
};

const collectRepoViolations = (root: string): Violation[] => {
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    return [];
  }
  const violations: Violation[] = [];
  for (const pluginEntry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!pluginEntry.isDirectory()) {
      continue;
    }
    const pluginDir = join(pluginsDir, pluginEntry.name);
    const skillsDir = join(pluginDir, "skills");
    if (existsSync(skillsDir) && statSync(skillsDir).isDirectory()) {
      for (const skillEntry of readdirSync(skillsDir, {
        withFileTypes: true,
      })) {
        if (!skillEntry.isDirectory()) {
          continue;
        }
        const skillFile = join(skillsDir, skillEntry.name, "SKILL.md");
        if (existsSync(skillFile) && statSync(skillFile).isFile()) {
          violations.push(...lintSkillFile(skillFile, root));
        }
      }
    }
    const agentsDir = join(pluginDir, "agents");
    if (existsSync(agentsDir) && statSync(agentsDir).isDirectory()) {
      for (const agentEntry of readdirSync(agentsDir, {
        withFileTypes: true,
      })) {
        if (
          agentEntry.isFile() &&
          agentEntry.name.endsWith(".md") &&
          agentEntry.name !== "README.md"
        ) {
          violations.push(
            ...lintAgentFile(join(agentsDir, agentEntry.name), root),
          );
        }
      }
    }
  }
  return violations;
};

const sortViolations = (violations: Violation[]): Violation[] =>
  [...violations].sort((a, b) =>
    a.file !== b.file
      ? a.file.localeCompare(b.file)
      : a.rule.localeCompare(b.rule),
  );

const fail = (message: string): never => {
  process.stderr.write(`lint-assets: ${message}\n`);
  return process.exit(2);
};

const lintTarget = (target: string, cwd: string): Violation[] => {
  const resolved = resolve(cwd, target);
  if (!existsSync(resolved)) {
    fail(`パスが存在しません: ${target}`);
  }
  const stat = statSync(resolved);
  if (stat.isDirectory()) {
    const pluginsDir = join(resolved, "plugins");
    if (existsSync(pluginsDir) && statSync(pluginsDir).isDirectory()) {
      return collectRepoViolations(resolved);
    }
    const directSkill = join(resolved, "SKILL.md");
    if (existsSync(directSkill) && statSync(directSkill).isFile()) {
      return lintSkillFile(directSkill, cwd);
    }
    fail(`検査対象のスキルまたはリポジトリルートではありません: ${target}`);
  }
  if (stat.isFile()) {
    const name = basename(resolved);
    if (name === "SKILL.md") {
      return lintSkillFile(resolved, cwd);
    }
    if (name.endsWith(".md") && name !== "README.md") {
      return lintAgentFile(resolved, cwd);
    }
    fail(`検査対象のスキルまたはエージェントファイルではありません: ${target}`);
  }
  fail(`通常ファイルまたはディレクトリではありません: ${target}`);
};

const main = (): void => {
  const args = process.argv.slice(2);
  const option = args.find((arg) => arg.startsWith("-"));
  if (option !== undefined) {
    fail(`未知のオプションです: ${option}`);
  }
  const cwd = process.cwd();
  const targets = args.length === 0 ? [cwd] : args;
  const rawViolations: Violation[] = [];
  try {
    for (const target of targets) {
      rawViolations.push(...lintTarget(target, cwd));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fail(`読み込みに失敗しました: ${message}`);
  }
  const violations = sortViolations(rawViolations);
  const result: LintResult = {
    valid: violations.length === 0,
    violations,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.valid ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  main();
}
