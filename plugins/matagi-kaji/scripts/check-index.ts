#!/usr/bin/env -S node --experimental-strip-types
/**
 * ルール索引（AGENTS.md）・相互リンク（[[slug]]）・ARCHITECTURE.md ツリーの静的検査。
 * リポジトリルートを対象に検査し、JSON 1 行 { valid, violations } を標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types check-index.ts [<path>...]
 * 引数省略時は cwd をリポジトリルートとして検査する。
 * exit 0 = 違反なし / 1 = 違反あり / 2 = 引数・I/O エラー（stderr のみ、stdout は空）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDirectRun } from "../../matagi/scripts/is-direct-run.ts";

export interface IndexViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface IndexLintResult {
  valid: boolean;
  violations: IndexViolation[];
}

export interface AgentsIndexEntry {
  line: number;
  path: string;
  plugin: string | null;
}

export interface ArchitecturePathEntry {
  line: number;
  path: string;
}

export interface IndexExclusion {
  path: string;
  reason: string;
}

export interface CheckIndexConfig {
  indexExclusions: IndexExclusion[];
}

interface FenceState {
  char: "`" | "~";
  length: number;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const INDEX_HEADING_RE = /^###\s+参照ルール索引\s*$/;
const SECTION_END_RE = /^#{1,3}\s+\S/;
const SUB_PLUGIN_RE = /^####\s+([A-Za-z0-9_-]+)/;
const TABLE_ROW_RE = /^\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|/;
const SLUG_RE = /\[\[([^\]]+)\]\]/g;
const INLINE_CODE_RE = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;
const ACCOMPANYING_PAREN_RE = /^[（(]([^）)]+)[）)]/;
const GENERIC_SLUGS = new Set(["README", "SKILL", "AGENT", "RULE"]);
const ARCH_HEADING_RE = /^##\s+ディレクトリ構造\s*$/;
const TREE_LINE_RE = /^((?:│ {3}| {4})*)(?:├──|└──)\s+(.+)$/;

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_PATH = join(SCRIPT_DIR, "check-index.config.json");

const toPosixRel = (baseDir: string, targetPath: string): string =>
  relative(baseDir, targetPath).replace(/\\/g, "/");

const matchFenceOpen = (
  line: string,
): (FenceState & { info: string }) | null => {
  const match = line.match(FENCE_OPEN_RE);
  if (!match) {
    return null;
  }
  const char = match[1][0] as "`" | "~";
  const info = match[2].trim();
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, length: match[1].length, info };
};

const matchFenceClose = (line: string, fence: FenceState): boolean => {
  const match = line.match(FENCE_CLOSE_RE);
  return (
    match !== null &&
    match[1][0] === fence.char &&
    match[1].length >= fence.length
  );
};

const findIndexHeadingLine = (content: string): number => {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (INDEX_HEADING_RE.test(lines[i])) {
      return i + 1;
    }
  }
  return 1;
};

/** AGENTS.md の「### 参照ルール索引」配下のテーブルからパス一覧を抽出する。 */
export const parseAgentsIndex = (content: string): AgentsIndexEntry[] => {
  const lines = content.split(/\r?\n/);
  const entries: AgentsIndexEntry[] = [];
  let inIndex = false;
  let currentPlugin: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inIndex) {
      if (INDEX_HEADING_RE.test(line)) {
        inIndex = true;
      }
      continue;
    }
    if (SECTION_END_RE.test(line)) {
      break;
    }
    const subMatch = line.match(SUB_PLUGIN_RE);
    if (subMatch) {
      currentPlugin = subMatch[1];
      continue;
    }
    const rowMatch = line.match(TABLE_ROW_RE);
    if (!rowMatch) {
      continue;
    }
    const rawPath = rowMatch[2].trim();
    const resolvedPath =
      !rawPath.startsWith("plugins/") && currentPlugin !== null
        ? `plugins/${currentPlugin}/${rawPath}`
        : rawPath;
    entries.push({
      line: i + 1,
      path: resolvedPath,
      plugin: currentPlugin,
    });
  }

  return entries;
};

const walkFiles = (
  dir: string,
  predicate: (filePath: string, name: string) => boolean,
  out: string[] = [],
): string[] => {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return out;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, predicate, out);
    } else if (entry.isFile() && predicate(fullPath, entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
};

const collectRuleFiles = (root: string): string[] => {
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    return [];
  }
  const files: string[] = [];
  for (const pluginEntry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!pluginEntry.isDirectory()) {
      continue;
    }
    const sharedRulesDir = join(pluginsDir, pluginEntry.name, "shared-rules");
    for (const fullPath of walkFiles(sharedRulesDir, (_p, name) =>
      name.endsWith("-rule.md"),
    )) {
      files.push(toPosixRel(root, fullPath));
    }
  }
  return files.sort();
};

/** AGENTS.md の索引テーブルと shared-rules 配下の *-rule.md の同期を検査する。 */
export const checkIndexSync = (
  root: string,
  agentsContent: string,
  exclusions: ReadonlySet<string>,
): IndexViolation[] => {
  const violations: IndexViolation[] = [];
  const entries = parseAgentsIndex(agentsContent);
  const indexedPaths = new Set<string>();

  for (const entry of entries) {
    indexedPaths.add(entry.path);
    if (!existsSync(join(root, entry.path))) {
      violations.push({
        file: "AGENTS.md",
        line: entry.line,
        rule: "index-path-missing",
        message: `索引に記載されたパスが存在しません: ${entry.path}`,
      });
    }
  }

  const indexHeadingLine = findIndexHeadingLine(agentsContent);
  for (const rulePath of collectRuleFiles(root)) {
    if (!indexedPaths.has(rulePath) && !exclusions.has(rulePath)) {
      violations.push({
        file: "AGENTS.md",
        line: indexHeadingLine,
        rule: "index-missing",
        message: `参照ルール索引に未登録です: ${rulePath}`,
      });
    }
  }

  return violations;
};

const collectMarkdownFiles = (root: string): string[] => {
  const files: string[] = [];
  for (const rootMd of ["AGENTS.md", "ARCHITECTURE.md"]) {
    const fullPath = join(root, rootMd);
    if (existsSync(fullPath) && statSync(fullPath).isFile()) {
      files.push(fullPath);
    }
  }
  walkFiles(join(root, "plugins"), (_p, name) => name.endsWith(".md"), files);
  return files;
};

/** リポジトリ内の解決可能な slug（md 基本名・skill/agent 名）を収集する。 */
export const collectKnownSlugs = (root: string): Set<string> => {
  const slugs = new Set<string>();
  for (const mdFile of collectMarkdownFiles(root)) {
    const base = basename(mdFile, ".md");
    if (!GENERIC_SLUGS.has(base)) {
      slugs.add(base);
    }
  }
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    return slugs;
  }
  for (const pluginEntry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!pluginEntry.isDirectory()) {
      continue;
    }
    for (const sub of ["skills", "agents"]) {
      const subDir = join(pluginsDir, pluginEntry.name, sub);
      if (!existsSync(subDir) || !statSync(subDir).isDirectory()) {
        continue;
      }
      for (const entry of readdirSync(subDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          slugs.add(entry.name);
        } else if (entry.isFile()) {
          const base = basename(entry.name, extname(entry.name));
          if (!GENERIC_SLUGS.has(base)) {
            slugs.add(base);
          }
        }
      }
    }
  }
  return slugs;
};

const collectPluginNames = (root: string): Set<string> => {
  const names = new Set<string>();
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    return names;
  }
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      names.add(entry.name);
    }
  }
  return names;
};

const collectInlineCodeRanges = (line: string): Array<[number, number]> => {
  const ranges: Array<[number, number]> = [];
  for (const match of line.matchAll(INLINE_CODE_RE)) {
    if (match.index !== undefined) {
      ranges.push([match.index, match.index + match[0].length]);
    }
  }
  return ranges;
};

const isInsideRanges = (
  index: number,
  ranges: ReadonlyArray<[number, number]>,
): boolean => ranges.some(([start, end]) => index >= start && index < end);

const isLikelyFilePath = (candidate: string): boolean =>
  /^[A-Za-z0-9_.\-/]+$/.test(candidate) &&
  (candidate.includes("/") || candidate.endsWith(".md"));

const resolveAccompanyingPath = (
  root: string,
  sourceFile: string,
  rawPath: string,
  pluginNames: ReadonlySet<string>,
): string => {
  if (
    rawPath.startsWith("plugins/") ||
    rawPath === "AGENTS.md" ||
    rawPath === "ARCHITECTURE.md"
  ) {
    return join(root, rawPath);
  }
  const firstSegment = rawPath.split("/")[0];
  if (pluginNames.has(firstSegment)) {
    return join(root, "plugins", rawPath);
  }
  const currentPluginMatch = sourceFile.match(/^plugins\/([^/]+)\//);
  if (currentPluginMatch !== null) {
    return join(root, "plugins", currentPluginMatch[1], rawPath);
  }
  return join(root, rawPath);
};

const extractAccompanyingSlug = (resolvedPath: string): string => {
  const base = basename(resolvedPath, extname(resolvedPath));
  return GENERIC_SLUGS.has(base) ? basename(dirname(resolvedPath)) : base;
};

/** 1ファイル内の [[slug]] を検査する（コードフェンス・インラインコードは除外）。 */
export const checkSlugsInContent = (
  file: string,
  content: string,
  knownSlugs: ReadonlySet<string>,
  options?: { root?: string; pluginNames?: ReadonlySet<string> },
): IndexViolation[] => {
  const violations: IndexViolation[] = [];
  const lines = content.split(/\r?\n/);
  let fence: FenceState | null = null;
  const root = options?.root;
  const pluginNames =
    options?.pluginNames ??
    (root !== undefined ? collectPluginNames(root) : new Set<string>());

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== null) {
      if (matchFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = matchFenceOpen(line);
    if (open !== null) {
      fence = { char: open.char, length: open.length };
      continue;
    }
    const inlineCodeRanges = collectInlineCodeRanges(line);
    for (const match of line.matchAll(SLUG_RE)) {
      if (
        match.index === undefined ||
        isInsideRanges(match.index, inlineCodeRanges)
      ) {
        continue;
      }
      const slug = match[1];
      if (!knownSlugs.has(slug)) {
        violations.push({
          file,
          line: i + 1,
          rule: "slug-unresolved",
          message: `未解決の相互リンクです: [[${slug}]]`,
        });
      }
      if (root === undefined) {
        continue;
      }
      const rest = line.slice(match.index + match[0].length);
      const parenMatch = rest.match(ACCOMPANYING_PAREN_RE);
      if (parenMatch === null) {
        continue;
      }
      const rawPath = parenMatch[1]
        .trim()
        .replace(/^`+/, "")
        .replace(/`+$/, "")
        .trim();
      if (!isLikelyFilePath(rawPath)) {
        continue;
      }
      const resolvedPath = resolveAccompanyingPath(
        root,
        file,
        rawPath,
        pluginNames,
      );
      if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) {
        violations.push({
          file,
          line: i + 1,
          rule: "slug-path-mismatch",
          message: `相互リンクの併記パスが存在しません: [[${slug}]]（${rawPath}）`,
        });
      } else if (extractAccompanyingSlug(resolvedPath) !== slug) {
        violations.push({
          file,
          line: i + 1,
          rule: "slug-path-mismatch",
          message: `相互リンクの slug と併記パスのファイル名が一致しません: [[${slug}]]（${rawPath}）`,
        });
      }
    }
  }

  return violations;
};

const parseArchitectureTreeInternal = (
  content: string,
): { entries: ArchitecturePathEntry[]; violations: IndexViolation[] } => {
  const lines = content.split(/\r?\n/);
  let inSection = false;
  let fence: FenceState | null = null;
  const entries: ArchitecturePathEntry[] = [];
  const violations: IndexViolation[] = [];
  const stack: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inSection) {
      if (ARCH_HEADING_RE.test(line)) {
        inSection = true;
      }
      continue;
    }
    if (fence === null) {
      const open = matchFenceOpen(line);
      if (open !== null) {
        fence = { char: open.char, length: open.length };
      } else if (/^##\s+\S/.test(line)) {
        break;
      }
      continue;
    }
    if (matchFenceClose(line, fence)) {
      break;
    }
    const treeMatch = line.match(TREE_LINE_RE);
    if (!treeMatch) {
      if (line.includes("├──") || line.includes("└──")) {
        violations.push({
          file: "ARCHITECTURE.md",
          line: i + 1,
          rule: "architecture-tree-invalid",
          message: `ARCHITECTURE.md のツリー行の書式が不正です: ${line.trim()}`,
        });
      }
      continue;
    }
    const prefix = treeMatch[1];
    const depth = Math.floor(prefix.length / 4) + 1;
    let rawEntry = treeMatch[2].split(/\s+(?:←|#)/)[0].trim();
    if (rawEntry.includes("→")) {
      rawEntry = rawEntry.split("→")[0].trim();
    }
    const cleaned = rawEntry.replace(/\/+$/, "");
    if (cleaned === "") {
      continue;
    }
    stack[depth] = cleaned;
    const relPath = stack.slice(1, depth + 1).join("/");
    entries.push({ line: i + 1, path: relPath });
  }

  return { entries, violations };
};

/** ARCHITECTURE.md の「## ディレクトリ構造」コードブロックからパス一覧を抽出する。 */
export const parseArchitectureTree = (
  content: string,
): ArchitecturePathEntry[] => parseArchitectureTreeInternal(content).entries;

/** ARCHITECTURE.md のディレクトリツリー記載パスの存在を検査する。 */
export const checkArchitecturePaths = (
  root: string,
  archContent: string,
): IndexViolation[] => {
  const { entries, violations: parseViolations } =
    parseArchitectureTreeInternal(archContent);
  const violations: IndexViolation[] = [...parseViolations];
  for (const entry of entries) {
    if (!existsSync(join(root, entry.path))) {
      violations.push({
        file: "ARCHITECTURE.md",
        line: entry.line,
        rule: "architecture-path-missing",
        message: `ARCHITECTURE.md に記載されたパスが存在しません: ${entry.path}`,
      });
    }
  }
  return violations;
};

const loadExclusions = (configPath: string): Set<string> => {
  if (!existsSync(configPath)) {
    return new Set();
  }
  const parsed = JSON.parse(
    readFileSync(configPath, "utf8"),
  ) as CheckIndexConfig;
  const set = new Set<string>();
  for (const item of parsed.indexExclusions ?? []) {
    set.add(item.path);
  }
  return set;
};

export const checkRepoIndex = (
  root: string,
  configPath: string = DEFAULT_CONFIG_PATH,
): IndexViolation[] => {
  const violations: IndexViolation[] = [];
  const exclusions = loadExclusions(configPath);

  const agentsPath = join(root, "AGENTS.md");
  if (existsSync(agentsPath) && statSync(agentsPath).isFile()) {
    violations.push(
      ...checkIndexSync(root, readFileSync(agentsPath, "utf8"), exclusions),
    );
  }

  const knownSlugs = collectKnownSlugs(root);
  const pluginNames = collectPluginNames(root);
  for (const mdFile of collectMarkdownFiles(root)) {
    violations.push(
      ...checkSlugsInContent(
        toPosixRel(root, mdFile),
        readFileSync(mdFile, "utf8"),
        knownSlugs,
        { root, pluginNames },
      ),
    );
  }

  const archPath = join(root, "ARCHITECTURE.md");
  if (existsSync(archPath) && statSync(archPath).isFile()) {
    violations.push(
      ...checkArchitecturePaths(root, readFileSync(archPath, "utf8")),
    );
  }

  return violations;
};

const sortViolations = (violations: IndexViolation[]): IndexViolation[] =>
  [...violations].sort((a, b) => {
    if (a.file !== b.file) {
      return a.file.localeCompare(b.file);
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    if (a.rule !== b.rule) {
      return a.rule.localeCompare(b.rule);
    }
    return a.message.localeCompare(b.message);
  });

const fail = (message: string): never => {
  process.stderr.write(`check-index: ${message}\n`);
  return process.exit(2);
};

const lintTarget = (target: string, cwd: string): IndexViolation[] => {
  const resolved = resolve(cwd, target);
  if (!existsSync(resolved)) {
    fail(`パスが存在しません: ${target}`);
  }
  const stat = statSync(resolved);
  if (!stat.isDirectory()) {
    fail(`リポジトリルートのディレクトリではありません: ${target}`);
  }
  const pluginsDir = join(resolved, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    fail(`検査対象のリポジトリルートではありません: ${target}`);
  }
  return checkRepoIndex(resolved);
};

const main = (): void => {
  const args = process.argv.slice(2);
  const option = args.find((arg) => arg.startsWith("-"));
  if (option !== undefined) {
    fail(`未知のオプションです: ${option}`);
  }
  const cwd = process.cwd();
  const targets = args.length === 0 ? [cwd] : args;
  const rawViolations: IndexViolation[] = [];
  try {
    for (const target of targets) {
      rawViolations.push(...lintTarget(target, cwd));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fail(`読み込みに失敗しました: ${message}`);
  }
  const violations = sortViolations(rawViolations);
  const result: IndexLintResult = {
    valid: violations.length === 0,
    violations,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.valid ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  main();
}
