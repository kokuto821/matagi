#!/usr/bin/env -S node --experimental-strip-types
/**
 * 変更対象ファイルを収集し、実装コード / テストコード / UI 候補 / その他へ機械分類するとともに、
 * domain-classification-rule.md の判定材料（パス・拡張子・package.json 依存シグナル）を JSON 1行で返す。
 * 最終的な domain 判定（frontend / backend / フォールバック）は呼び出し側モデルが行う。
 *
 * 使い方:
 *   node --experimental-strip-types classify-files.ts [--git] [--base <ref>] [--cwd <dir>] [--] [<file-or-dir...>]
 *   - ファイル/ディレクトリ未指定時は --git と同様に git 変更差分（未コミット + base...HEAD）を収集する。
 *   - git モードの出力パスは git リポジトリルート（--show-toplevel）基準の POSIX 相対パス。
 *   - args モードの出力パスは --cwd（既定は現在のディレクトリ）基準の POSIX 相対パス。
 *   - --git / --base と明示ファイル引数の併用はエラー（exit 2）。
 * 出力 (stdout, JSON 1行):
 *   { source, baseRef, files, grouped: { code, test, uiCandidates, other, deleted }, projectSignals }
 * 終了コード: 0 = 成功 / 2 = 引数・git・I/O エラー（stderr のみ出力）
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { isDirectRun } from "./is-direct-run.ts";

export type FileRole = "code" | "test" | "other";

export type ClassifiedFile = {
  path: string;
  role: FileRole;
  isUiCandidate: boolean;
  extension: string;
  domainSignals: {
    frontend: string[];
    backend: string[];
  };
};

export type ProjectSignals = {
  packageJsonFound: boolean;
  frontendDeps: string[];
  backendDeps: string[];
};

type CliIo = {
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
};

const CLI_ARGV_START_INDEX = 2;
const GIT_MAX_BUFFER_BYTES = 256 * 1024 * 1024;
const UTF8_BOM = "\uFEFF";

const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".rb",
  ".php",
  ".cs",
  ".swift",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".html",
  ".vue",
  ".svelte",
]);

const UI_EXTENSIONS = new Set([
  ".tsx",
  ".jsx",
  ".css",
  ".scss",
  ".sass",
  ".less",
  ".html",
  ".vue",
  ".svelte",
]);

const UI_DIR_SEGMENTS = new Set(["components", "pages", "views", "ui"]);
const TEST_DIR_SEGMENTS = new Set(["__tests__", "tests", "test", "spec"]);
const TEST_FILE_PATTERN =
  /(?:\.(?:test|spec)\.[^.]+$|_(?:test|spec)\.[^.]+$|^test_[^/]+\.[^.]+$)/i;

const FRONTEND_DIR_SEGMENTS = new Set([
  "frontend",
  "client",
  "web",
  "components",
  "pages",
  "views",
  "ui",
  "hooks",
]);

const BACKEND_DIR_SEGMENTS = new Set([
  "backend",
  "server",
  "api",
  "db",
  "database",
  "controllers",
  "services",
  "repositories",
  "migrations",
]);

const FRONTEND_DEP_NAMES = [
  "react",
  "react-dom",
  "next",
  "vue",
  "nuxt",
  "svelte",
  "tailwindcss",
  "@tailwindcss/vite",
  "@tailwindcss/postcss",
];

const BACKEND_DEP_NAMES = [
  "express",
  "fastify",
  "hono",
  "koa",
  "@nestjs/core",
  "prisma",
  "@prisma/client",
  "drizzle-orm",
  "typeorm",
  "sequelize",
];

const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
]);

const compareCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const uniqueSorted = (items: string[]): string[] =>
  [...new Set(items)].sort(compareCodePoint);

const toPosixPath = (p: string): string => p.replace(/\\/g, "/");

export const classifyFilePath = (filePath: string): ClassifiedFile => {
  const normalized = toPosixPath(filePath).replace(/^(?:\.\/)+/, "");
  const ext = extname(normalized).toLowerCase();
  const base = basename(normalized);
  const segments = normalized.split("/");
  const dirSegments = segments.slice(0, -1).map((s) => s.toLowerCase());

  const isTestDir = dirSegments.some((seg) => TEST_DIR_SEGMENTS.has(seg));
  const isTestName = TEST_FILE_PATTERN.test(base);
  const isCodeExt = CODE_EXTENSIONS.has(ext);

  let role: FileRole = "other";
  if (isCodeExt && (isTestDir || isTestName)) {
    role = "test";
  } else if (isCodeExt) {
    role = "code";
  }

  const isUiCandidate =
    role === "code" &&
    (UI_EXTENSIONS.has(ext) ||
      dirSegments.some((seg) => UI_DIR_SEGMENTS.has(seg)));

  const frontendSignals: string[] = [];
  const backendSignals: string[] = [];

  if (UI_EXTENSIONS.has(ext)) {
    frontendSignals.push(`ext:${ext}`);
  }
  for (const seg of dirSegments) {
    if (FRONTEND_DIR_SEGMENTS.has(seg)) {
      const token = `dir:${seg}`;
      if (!frontendSignals.includes(token)) {
        frontendSignals.push(token);
      }
    }
    if (BACKEND_DIR_SEGMENTS.has(seg)) {
      const token = `dir:${seg}`;
      if (!backendSignals.includes(token)) {
        backendSignals.push(token);
      }
    }
  }

  return {
    path: normalized,
    role,
    isUiCandidate,
    extension: ext,
    domainSignals: {
      frontend: frontendSignals,
      backend: backendSignals,
    },
  };
};

export const parseGitStatusPorcelainZ = (
  output: string,
): { present: string[]; deleted: string[] } => {
  const present: string[] = [];
  const deleted: string[] = [];
  const tokens = output.split("\0");

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }
    const x = entry[0] ?? " ";
    const y = entry[1] ?? " ";
    const filePath = toPosixPath(entry.slice(3));

    if (x === "R" || x === "C") {
      // porcelain v1 -z では X が R または C のときだけ次トークンに ORIG_PATH が入る
      const origPath = tokens[i + 1];
      i += 1;
      if (y === "D") {
        deleted.push(filePath);
      } else {
        present.push(filePath);
      }
      // Copy (C) のコピー元は未削除・未変更なので deleted に入れない
      if (x === "R" && origPath) {
        deleted.push(toPosixPath(origPath));
      }
      continue;
    }

    if (x === "D" || y === "D") {
      deleted.push(filePath);
    } else {
      present.push(filePath);
    }
  }

  return {
    present: uniqueSorted(present),
    deleted: uniqueSorted(deleted),
  };
};

export const parseGitDiffNameStatusZ = (
  output: string,
): { present: string[]; deleted: string[] } => {
  const present: string[] = [];
  const deleted: string[] = [];
  const tokens = output.split("\0");

  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (!status) {
      continue;
    }
    const code = status[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      // Copy (C) のコピー元は削除・変更されていないため追加しない
      if (code === "R" && oldPath) {
        deleted.push(toPosixPath(oldPath));
      }
      if (newPath) {
        present.push(toPosixPath(newPath));
      }
      continue;
    }
    const filePath = tokens[i + 1];
    i += 1;
    if (!filePath) {
      continue;
    }
    const posix = toPosixPath(filePath);
    if (code === "D") {
      deleted.push(posix);
    } else {
      present.push(posix);
    }
  }

  return {
    present: uniqueSorted(present),
    deleted: uniqueSorted(deleted),
  };
};

export const detectProjectSignals = (
  cwd: string,
  fallbackRoot?: string,
): ProjectSignals => {
  const tryDir = (dir: string): ProjectSignals | null => {
    const pkgPath = join(dir, "package.json");
    let exists = false;
    try {
      exists = statSync(pkgPath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return null;
    }

    try {
      const raw = readFileSync(pkgPath, "utf8");
      const stripped = raw.startsWith(UTF8_BOM) ? raw.slice(1) : raw;
      const parsed: unknown = JSON.parse(stripped);
      if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      ) {
        return { packageJsonFound: true, frontendDeps: [], backendDeps: [] };
      }
      const pkg = parsed as Record<string, unknown>;
      const allDeps = new Set<string>();
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
      ]) {
        const section = pkg[field];
        if (
          section !== null &&
          typeof section === "object" &&
          !Array.isArray(section)
        ) {
          for (const name of Object.keys(section as Record<string, unknown>)) {
            allDeps.add(name);
          }
        }
      }
      return {
        packageJsonFound: true,
        frontendDeps: FRONTEND_DEP_NAMES.filter((d) => allDeps.has(d)).sort(
          compareCodePoint,
        ),
        backendDeps: BACKEND_DEP_NAMES.filter((d) => allDeps.has(d)).sort(
          compareCodePoint,
        ),
      };
    } catch {
      return { packageJsonFound: true, frontendDeps: [], backendDeps: [] };
    }
  };

  const primary = tryDir(cwd);
  if (primary !== null) {
    return primary;
  }
  if (fallbackRoot !== undefined && resolve(fallbackRoot) !== resolve(cwd)) {
    const fallback = tryDir(fallbackRoot);
    if (fallback !== null) {
      return fallback;
    }
  }
  return { packageJsonFound: false, frontendDeps: [], backendDeps: [] };
};

const walkFiles = (dirPath: string, root: string, out: string[]): void => {
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    compareCodePoint(a.name, b.name),
  );
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }
      walkFiles(full, root, out);
      continue;
    }
    if (entry.isFile()) {
      out.push(toPosixPath(relative(root, full)));
    }
  }
};

const collectFromArgs = (targets: string[], cwd: string): string[] => {
  const collected: string[] = [];
  for (const target of targets) {
    const abs = resolve(cwd, target);
    const st = statSync(abs);
    if (st.isDirectory()) {
      walkFiles(abs, cwd, collected);
    } else if (st.isFile()) {
      collected.push(toPosixPath(relative(cwd, abs)));
    } else {
      throw new Error(`通常ファイルでもディレクトリでもありません: ${target}`);
    }
  }
  return uniqueSorted(collected);
};

const runGit = (args: string[], cwd: string) =>
  spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER_BYTES,
  });

const formatGitError = (res: ReturnType<typeof runGit>): string =>
  (res.error?.message ?? res.stderr ?? "").trim() ||
  `exit status ${String(res.status)}`;

const collectFromGit = (
  cwd: string,
  baseRef: string | undefined,
): {
  present: string[];
  deleted: string[];
  resolvedBaseRef: string | null;
  repoRoot: string;
} => {
  const topLevelRes = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (topLevelRes.error || topLevelRes.status !== 0) {
    throw new Error(
      `git リポジトリ配下ではありません: ${formatGitError(topLevelRes)}`,
    );
  }
  const repoRoot = topLevelRes.stdout.trim();

  const statusRes = runGit(["status", "--porcelain", "-z", "-uall"], repoRoot);
  if (statusRes.error || statusRes.status !== 0) {
    throw new Error(`git status に失敗しました: ${formatGitError(statusRes)}`);
  }
  const statusParsed = parseGitStatusPorcelainZ(statusRes.stdout ?? "");
  const presentSet = new Set<string>(statusParsed.present);
  const deletedSet = new Set<string>(statusParsed.deleted);

  const headExists =
    runGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], repoRoot)
      .status === 0;

  let resolvedBase: string | null = null;
  if (baseRef !== undefined) {
    if (!headExists) {
      throw new Error(
        `HEAD にコミットが存在しないため --base ${baseRef} との差分を取得できません`,
      );
    }
    const verify = runGit(
      ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`],
      repoRoot,
    );
    if (verify.status !== 0) {
      throw new Error(`指定された --base ref が存在しません: ${baseRef}`);
    }
    resolvedBase = baseRef;
  } else if (headExists) {
    const verifyMain = runGit(
      ["rev-parse", "--verify", "--quiet", "main^{commit}"],
      repoRoot,
    );
    if (verifyMain.status === 0) {
      resolvedBase = "main";
    }
  }

  if (resolvedBase !== null) {
    const diffRes = runGit(
      [
        "-c",
        "diff.relative=false",
        "diff",
        "--name-status",
        "-z",
        `${resolvedBase}...HEAD`,
      ],
      repoRoot,
    );
    if (diffRes.error || diffRes.status !== 0) {
      throw new Error(`git diff に失敗しました: ${formatGitError(diffRes)}`);
    }
    const diffParsed = parseGitDiffNameStatusZ(diffRes.stdout ?? "");
    for (const p of diffParsed.present) presentSet.add(p);
    for (const d of diffParsed.deleted) deletedSet.add(d);
  }

  // 作業ツリー（repoRoot 基準）上の実在有無で present / deleted を確定する
  const finalPresent: string[] = [];
  const finalDeleted: string[] = [];
  const allPaths = uniqueSorted([...presentSet, ...deletedSet]);
  for (const rel of allPaths) {
    let exists = false;
    try {
      exists = statSync(join(repoRoot, rel)).isFile();
    } catch {
      exists = false;
    }
    if (exists) {
      finalPresent.push(rel);
    } else if (deletedSet.has(rel)) {
      finalDeleted.push(rel);
    }
  }

  return {
    present: finalPresent,
    deleted: finalDeleted,
    resolvedBaseRef: resolvedBase,
    repoRoot,
  };
};

export const runCli = (args: string[], io: CliIo = {}): number => {
  const writeStdout =
    io.writeStdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr =
    io.writeStderr ?? ((s: string) => process.stderr.write(s));

  let useGitFlag = false;
  let baseRef: string | undefined;
  let cwd = process.cwd();
  let hasCwd = false;
  let afterDoubleDash = false;
  const targets: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg === "--git") {
      useGitFlag = true;
      continue;
    }
    if (!afterDoubleDash && arg === "--base") {
      if (baseRef !== undefined) {
        writeStderr("error: --base は複数回指定できません\n");
        return 2;
      }
      const next = args[i + 1];
      if (next === undefined || next.length === 0 || next.startsWith("-")) {
        writeStderr(
          "error: --base にはブランチまたはコミット ref を指定してください\n",
        );
        return 2;
      }
      baseRef = next;
      i += 1;
      continue;
    }
    if (!afterDoubleDash && arg === "--cwd") {
      if (hasCwd) {
        writeStderr("error: --cwd は複数回指定できません\n");
        return 2;
      }
      const next = args[i + 1];
      if (next === undefined || next.length === 0 || next.startsWith("-")) {
        writeStderr("error: --cwd にはディレクトリパスを指定してください\n");
        return 2;
      }
      cwd = next;
      hasCwd = true;
      i += 1;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      writeStderr(`error: 未知のオプションです: ${arg}\n`);
      return 2;
    }
    if (arg.length === 0) {
      writeStderr("error: 空文字のパスは指定できません\n");
      return 2;
    }
    targets.push(arg);
  }

  if (useGitFlag && targets.length > 0) {
    writeStderr("error: --git とファイル/ディレクトリ引数は併用できません\n");
    return 2;
  }
  if (baseRef !== undefined && targets.length > 0) {
    writeStderr("error: --base とファイル/ディレクトリ引数は併用できません\n");
    return 2;
  }

  const resolvedCwd = resolve(cwd);
  let isDir = false;
  try {
    isDir = statSync(resolvedCwd).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    writeStderr(`error: --cwd のディレクトリが存在しません: ${cwd}\n`);
    return 2;
  }

  const source: "git" | "args" = targets.length > 0 ? "args" : "git";
  let presentPaths: string[];
  let deletedPaths: string[] = [];
  let resolvedBaseRef: string | null = null;
  let fallbackRoot: string | undefined;

  try {
    if (source === "args") {
      presentPaths = collectFromArgs(targets, resolvedCwd);
    } else {
      const gitRes = collectFromGit(resolvedCwd, baseRef);
      presentPaths = gitRes.present;
      deletedPaths = gitRes.deleted;
      resolvedBaseRef = gitRes.resolvedBaseRef;
      fallbackRoot = gitRes.repoRoot;
    }
  } catch (err) {
    writeStderr(
      `error: 対象ファイルの収集に失敗しました: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }

  const files = presentPaths.map((p) => classifyFilePath(p));
  const grouped = {
    code: files.filter((f) => f.role === "code").map((f) => f.path),
    test: files.filter((f) => f.role === "test").map((f) => f.path),
    uiCandidates: files.filter((f) => f.isUiCandidate).map((f) => f.path),
    other: files.filter((f) => f.role === "other").map((f) => f.path),
    deleted: deletedPaths,
  };

  const projectSignals = detectProjectSignals(resolvedCwd, fallbackRoot);

  writeStdout(
    `${JSON.stringify({
      source,
      baseRef: resolvedBaseRef,
      files,
      grouped,
      projectSignals,
    })}\n`,
  );
  return 0;
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(CLI_ARGV_START_INDEX));
}
