#!/usr/bin/env -S node --experimental-strip-types
/**
 * evaluate-skill の決定論的処理（出力先解決・iteration 採番・ベンチマーク/trigger 集計）を行う CLI。
 * 結果は JSON 1 行で stdout へ出力する。
 *
 * 使い方:
 *   node --experimental-strip-types eval-cli.ts resolve-output-dir [--repo-root <dir>] [--settings <path>] [--user-dir <path>]
 *   node --experimental-strip-types eval-cli.ts next-iteration --output-dir <dir> --skill <name>
 *   node --experimental-strip-types eval-cli.ts summarize [--benchmark <path>] [--trigger <path>]
 *
 * 終了コード:
 *   0 = 成功 (ok)
 *   1 = 規約上の拒否・確認要求・不正入力 (needs-confirm / abort / invalid)
 *   2 = 使い方の誤り・I/O エラー（stderr にメッセージ、stdout は空）
 */

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isDirectRun } from "../../../../matagi/scripts/is-direct-run.ts";

const DEFAULT_OUTPUT_DIR = "eval-result";
const DEFAULT_SETTINGS_REL = ".claude/matagi-kaji-settings.json";
const PASS_THRESHOLD_NUM = 9;
const PASS_THRESHOLD_DEN = 10;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const expandHome = (inputPath: string): string => {
  if (inputPath === "~") return homedir();
  if (inputPath.startsWith("~/")) return join(homedir(), inputPath.slice(2));
  return inputPath;
};

export type ResolveOutputDirOptions = {
  repoRoot: string;
  settingsPath?: string;
  userDir?: string;
};

export type ResolveOutputDirResult =
  | {
      status: "ok";
      source: "user" | "settings";
      outputDir: string;
      resolvedDir: string;
      underPlugins: false;
    }
  | {
      status: "needs-confirm";
      reason: "default-output-dir" | "under-plugins";
      source: "user" | "settings" | "default";
      outputDir: string;
      resolvedDir: string;
      underPlugins: boolean;
      message: string;
    }
  | {
      status: "abort";
      reason: "invalid-settings";
      message: string;
    };

export type NextIterationOptions = {
  outputDir: string;
  skill: string;
};

export type NextIterationResult = {
  status: "ok";
  skill: string;
  iterationsDir: string;
  existingIterations: number[];
  nextIteration: number;
  iterationDir: string;
};

export type RateSummary = {
  passed: number;
  total: number;
  rate: number;
  percent: number;
};

export type CaseEvalSummary = {
  evalId: string;
  withSkill: { passed: number; total: number };
  withoutSkill: { passed: number; total: number };
};

export type ConfigBenchmarkMean = {
  passRateMean: number;
  passRatePercent: number;
  timeSecondsMean: number;
  tokensMean: number;
};

export type TriggerQuerySummary = {
  query: string;
  shouldTrigger: boolean;
  type: "正例" | "負例";
  triggers: number;
  runs: number;
  pass: boolean;
  verdict: "合格" | "不合格";
};

export type SummarizeResult =
  | {
      status: "ok";
      eval?: {
        verdict: "PASS" | "FAIL";
        withSkill: RateSummary;
        withoutSkill: RateSummary;
        cases: CaseEvalSummary[];
      };
      benchmark?: {
        withSkill: ConfigBenchmarkMean;
        withoutSkill: ConfigBenchmarkMean;
        delta: {
          passRate: number;
          passRateFormatted: string;
          timeSeconds: number;
          timeSecondsFormatted: string;
          tokens: number;
          tokensFormatted: string;
        };
        passRateDiscrepancy: boolean;
      };
      trigger?: {
        totalQueries: number;
        passedQueries: number;
        failedQueries: number;
        passRate: number;
        passPercent: number;
        positive: { total: number; passed: number };
        negative: { total: number; passed: number };
        queries: TriggerQuerySummary[];
      };
    }
  | {
      status: "invalid";
      reason: "invalid-benchmark" | "invalid-trigger";
      message: string;
    };

class CliUsageError extends Error {}

const isUnderDir = (targetPath: string, baseDir: string): boolean => {
  const rel = relative(resolve(baseDir), resolve(targetPath));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const isErrnoException = (err: unknown): err is NodeJS.ErrnoException =>
  typeof err === "object" && err !== null && "code" in err;

const buildPathResult = (
  repoRoot: string,
  outputDir: string,
  source: "user" | "settings",
): ResolveOutputDirResult => {
  const resolvedDir = resolve(repoRoot, expandHome(outputDir));
  if (isUnderDir(resolvedDir, join(repoRoot, "plugins"))) {
    return {
      status: "needs-confirm",
      reason: "under-plugins",
      source,
      outputDir,
      resolvedDir,
      underPlugins: true,
      message:
        "plugins/ 配下は配布物のため出力先にできません。別の場所を指定してください",
    };
  }
  return {
    status: "ok",
    source,
    outputDir,
    resolvedDir,
    underPlugins: false,
  };
};

/** 出力先優先順位（ユーザー指定 → 設定 → 既定）と plugins/ 配下判定を行う */
export const resolveOutputDir = (
  options: ResolveOutputDirOptions,
): ResolveOutputDirResult => {
  const repoRoot = resolve(expandHome(options.repoRoot));

  if (options.userDir !== undefined) {
    return buildPathResult(repoRoot, options.userDir, "user");
  }

  const settingsPath = options.settingsPath
    ? resolve(repoRoot, expandHome(options.settingsPath))
    : join(repoRoot, DEFAULT_SETTINGS_REL);

  let rawSettings: string | undefined;
  try {
    rawSettings = readFileSync(settingsPath, "utf-8");
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      rawSettings = undefined;
    } else {
      throw err;
    }
  }

  if (rawSettings !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawSettings);
    } catch {
      return {
        status: "abort",
        reason: "invalid-settings",
        message: "設定ファイルの JSON 構文が不正です",
      };
    }

    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {
        status: "abort",
        reason: "invalid-settings",
        message: "設定ファイルのルートは JSON オブジェクトである必要があります",
      };
    }

    const record = parsed as Record<string, unknown>;
    if ("evalOutputDir" in record && record.evalOutputDir !== undefined) {
      if (
        typeof record.evalOutputDir !== "string" ||
        record.evalOutputDir.trim() === ""
      ) {
        return {
          status: "abort",
          reason: "invalid-settings",
          message: "evalOutputDir は空でない文字列である必要があります",
        };
      }
      return buildPathResult(repoRoot, record.evalOutputDir, "settings");
    }
  }

  const resolvedDefault = resolve(repoRoot, DEFAULT_OUTPUT_DIR);
  return {
    status: "needs-confirm",
    reason: "default-output-dir",
    source: "default",
    outputDir: DEFAULT_OUTPUT_DIR,
    resolvedDir: resolvedDefault,
    underPlugins: false,
    message: `設定がないため既定の出力先 (${DEFAULT_OUTPUT_DIR}/) を使用してよいかユーザーに確認してください`,
  };
};

/** iterations/<skill>/ 配下の既存最大 N + 1 を返す */
export const nextIteration = (
  options: NextIterationOptions,
): NextIterationResult => {
  const iterationsDir = join(
    expandHome(options.outputDir),
    "iterations",
    options.skill,
  );
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(iterationsDir, { withFileTypes: true });
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return {
        status: "ok",
        skill: options.skill,
        iterationsDir,
        existingIterations: [],
        nextIteration: 1,
        iterationDir: join(iterationsDir, "iteration-1"),
      };
    }
    throw err;
  }

  const existingIterations: number[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^iteration-(\d+)$/.exec(entry.name);
    if (!match) continue;
    const num = Number.parseInt(match[1], 10);
    if (num >= 1) {
      existingIterations.push(num);
    }
  }
  existingIterations.sort((a, b) => a - b);

  const maxExisting =
    existingIterations.length > 0
      ? existingIterations[existingIterations.length - 1]
      : 0;
  const next = maxExisting + 1;

  return {
    status: "ok",
    skill: options.skill,
    iterationsDir,
    existingIterations,
    nextIteration: next,
    iterationDir: join(iterationsDir, `iteration-${next}`),
  };
};

type ParsedBenchmarkRun = {
  evalId: string | number;
  configuration: "with_skill" | "without_skill";
  passRate?: number;
  passed: number;
  total: number;
  timeSeconds: number;
  tokens: number;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

const parseBenchmarkRuns = (data: unknown): ParsedBenchmarkRun[] | null => {
  if (
    !isPlainObject(data) ||
    !Array.isArray(data.runs) ||
    data.runs.length === 0
  ) {
    return null;
  }
  const runs: ParsedBenchmarkRun[] = [];
  for (const item of data.runs) {
    if (!isPlainObject(item)) return null;
    const evalId = item.eval_id;
    if (typeof evalId !== "string" && !isFiniteNumber(evalId)) return null;
    if (
      item.configuration !== "with_skill" &&
      item.configuration !== "without_skill"
    ) {
      return null;
    }
    if (!isPlainObject(item.result)) return null;
    const r = item.result;
    if (
      !isFiniteNumber(r.passed) ||
      r.passed < 0 ||
      !isFiniteNumber(r.total) ||
      r.total <= 0 ||
      r.passed > r.total ||
      !isFiniteNumber(r.time_seconds) ||
      r.time_seconds < 0 ||
      !isFiniteNumber(r.tokens) ||
      r.tokens < 0
    ) {
      return null;
    }
    if (
      r.pass_rate !== undefined &&
      (!isFiniteNumber(r.pass_rate) || r.pass_rate < 0 || r.pass_rate > 1)
    ) {
      return null;
    }
    runs.push({
      evalId,
      configuration: item.configuration,
      passRate: r.pass_rate,
      passed: r.passed,
      total: r.total,
      timeSeconds: r.time_seconds,
      tokens: r.tokens,
    });
  }
  return runs;
};

const formatSigned = (value: number, decimals: number): string => {
  const rounded =
    decimals === 0 ? Math.round(value) : Number(value.toFixed(decimals));
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const sign = normalized >= 0 ? "+" : "";
  return `${sign}${normalized.toFixed(decimals)}`;
};

const computeConfigStats = (
  runs: ParsedBenchmarkRun[],
): { rateSummary: RateSummary; mean: ConfigBenchmarkMean } => {
  let passed = 0;
  let total = 0;
  let passRateSum = 0;
  let timeSum = 0;
  let tokensSum = 0;

  for (const run of runs) {
    passed += run.passed;
    total += run.total;
    passRateSum +=
      run.passRate !== undefined ? run.passRate : run.passed / run.total;
    timeSum += run.timeSeconds;
    tokensSum += run.tokens;
  }

  const rate = passed / total;
  const passRateMean = passRateSum / runs.length;
  return {
    rateSummary: {
      passed,
      total,
      rate,
      percent: Math.round(rate * 100),
    },
    mean: {
      passRateMean,
      passRatePercent: Math.round(passRateMean * 100),
      timeSecondsMean: timeSum / runs.length,
      tokensMean: tokensSum / runs.length,
    },
  };
};

const compareEvalIds = (a: string, b: string): number => {
  const numA = Number(a);
  const numB = Number(b);
  if (Number.isFinite(numA) && Number.isFinite(numB) && a !== "" && b !== "") {
    return numA - numB;
  }
  return a.localeCompare(b);
};

const summarizeBenchmark = (
  data: unknown,
):
  | {
      ok: true;
      eval: NonNullable<Extract<SummarizeResult, { status: "ok" }>["eval"]>;
      benchmark: NonNullable<
        Extract<SummarizeResult, { status: "ok" }>["benchmark"]
      >;
    }
  | { ok: false; message: string } => {
  const runs = parseBenchmarkRuns(data);
  if (!runs) {
    return { ok: false, message: "benchmark.json の形式が不正です" };
  }

  const withRuns = runs.filter((r) => r.configuration === "with_skill");
  const withoutRuns = runs.filter((r) => r.configuration === "without_skill");
  if (withRuns.length === 0 || withoutRuns.length === 0) {
    return {
      ok: false,
      message: "with_skill と without_skill の両方の結果が必要です",
    };
  }

  const withStats = computeConfigStats(withRuns);
  const withoutStats = computeConfigStats(withoutRuns);

  const caseMap = new Map<
    string,
    {
      withSkill: { passed: number; total: number };
      withoutSkill: { passed: number; total: number };
    }
  >();

  for (const run of runs) {
    const id = String(run.evalId);
    const entry = caseMap.get(id) ?? {
      withSkill: { passed: 0, total: 0 },
      withoutSkill: { passed: 0, total: 0 },
    };
    const target =
      run.configuration === "with_skill" ? entry.withSkill : entry.withoutSkill;
    target.passed += run.passed;
    target.total += run.total;
    caseMap.set(id, entry);
  }

  const cases: CaseEvalSummary[] = [...caseMap.entries()]
    .sort(([a], [b]) => compareEvalIds(a, b))
    .map(([evalId, counts]) => ({ evalId, ...counts }));

  const verdict =
    withStats.rateSummary.passed * PASS_THRESHOLD_DEN >=
    withStats.rateSummary.total * PASS_THRESHOLD_NUM
      ? "PASS"
      : "FAIL";

  const passRateDiff =
    withStats.mean.passRateMean - withoutStats.mean.passRateMean;
  const timeDiff =
    withStats.mean.timeSecondsMean - withoutStats.mean.timeSecondsMean;
  const tokensDiff = Math.round(
    withStats.mean.tokensMean - withoutStats.mean.tokensMean,
  );

  return {
    ok: true,
    eval: {
      verdict,
      withSkill: withStats.rateSummary,
      withoutSkill: withoutStats.rateSummary,
      cases,
    },
    benchmark: {
      withSkill: withStats.mean,
      withoutSkill: withoutStats.mean,
      delta: {
        passRate: passRateDiff,
        passRateFormatted: formatSigned(passRateDiff, 2),
        timeSeconds: timeDiff,
        timeSecondsFormatted: formatSigned(timeDiff, 1),
        tokens: tokensDiff,
        tokensFormatted: formatSigned(tokensDiff, 0),
      },
      passRateDiscrepancy:
        withStats.mean.passRatePercent !== withStats.rateSummary.percent ||
        withoutStats.mean.passRatePercent !== withoutStats.rateSummary.percent,
    },
  };
};

const extractTriggerEntries = (data: unknown): unknown[] | null => {
  if (Array.isArray(data)) return data;
  if (!isPlainObject(data)) return null;
  if (Array.isArray(data.history) && data.history.length > 0) {
    const latest = data.history[data.history.length - 1];
    if (!isPlainObject(latest)) return null;
    const hasTrain = Array.isArray(latest.train_results);
    const hasTest = Array.isArray(latest.test_results);
    if (hasTrain || hasTest) {
      return [
        ...(hasTrain ? (latest.train_results as unknown[]) : []),
        ...(hasTest ? (latest.test_results as unknown[]) : []),
      ];
    }
    if (Array.isArray(latest.results)) return latest.results;
  }
  if (Array.isArray(data.results)) return data.results;
  return null;
};

const summarizeTrigger = (
  data: unknown,
):
  | {
      ok: true;
      trigger: NonNullable<
        Extract<SummarizeResult, { status: "ok" }>["trigger"]
      >;
    }
  | { ok: false; message: string } => {
  const entries = extractTriggerEntries(data);
  if (!entries || entries.length === 0) {
    return { ok: false, message: "trigger 結果の形式が不正です" };
  }

  const queries: TriggerQuerySummary[] = [];
  let positiveTotal = 0;
  let positivePassed = 0;
  let negativeTotal = 0;
  let negativePassed = 0;

  for (const item of entries) {
    if (!isPlainObject(item)) {
      return { ok: false, message: "trigger クエリ要素が不正です" };
    }
    if (
      typeof item.query !== "string" ||
      typeof item.should_trigger !== "boolean" ||
      !isFiniteNumber(item.triggers) ||
      item.triggers < 0 ||
      !isFiniteNumber(item.runs) ||
      item.runs <= 0
    ) {
      return {
        ok: false,
        message: "trigger クエリ要素の必須フィールドが不足または不正です",
      };
    }

    const pass =
      typeof item.pass === "boolean"
        ? item.pass
        : item.should_trigger
          ? item.triggers > 0
          : item.triggers === 0;

    if (item.should_trigger) {
      positiveTotal++;
      if (pass) positivePassed++;
    } else {
      negativeTotal++;
      if (pass) negativePassed++;
    }

    queries.push({
      query: item.query,
      shouldTrigger: item.should_trigger,
      type: item.should_trigger ? "正例" : "負例",
      triggers: item.triggers,
      runs: item.runs,
      pass,
      verdict: pass ? "合格" : "不合格",
    });
  }

  const totalQueries = queries.length;
  const passedQueries = positivePassed + negativePassed;
  const passRate = passedQueries / totalQueries;

  return {
    ok: true,
    trigger: {
      totalQueries,
      passedQueries,
      failedQueries: totalQueries - passedQueries,
      passRate,
      passPercent: Math.round(passRate * 100),
      positive: { total: positiveTotal, passed: positivePassed },
      negative: { total: negativeTotal, passed: negativePassed },
      queries,
    },
  };
};

/** benchmark.json / trigger results.json を集計して合否・平均・差分を返す */
export const summarize = (options: {
  benchmarkPath?: string;
  triggerPath?: string;
}): SummarizeResult => {
  let evalSummary:
    | NonNullable<Extract<SummarizeResult, { status: "ok" }>["eval"]>
    | undefined;
  let benchmarkSummary:
    | NonNullable<Extract<SummarizeResult, { status: "ok" }>["benchmark"]>
    | undefined;
  let triggerSummary:
    | NonNullable<Extract<SummarizeResult, { status: "ok" }>["trigger"]>
    | undefined;

  if (options.benchmarkPath !== undefined) {
    const raw = readFileSync(expandHome(options.benchmarkPath), "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        status: "invalid",
        reason: "invalid-benchmark",
        message: "benchmark.json の JSON 構文が不正です",
      };
    }
    const res = summarizeBenchmark(parsed);
    if (!res.ok) {
      return {
        status: "invalid",
        reason: "invalid-benchmark",
        message: res.message,
      };
    }
    evalSummary = res.eval;
    benchmarkSummary = res.benchmark;
  }

  if (options.triggerPath !== undefined) {
    const raw = readFileSync(expandHome(options.triggerPath), "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        status: "invalid",
        reason: "invalid-trigger",
        message: "trigger 結果ファイルの JSON 構文が不正です",
      };
    }
    const res = summarizeTrigger(parsed);
    if (!res.ok) {
      return {
        status: "invalid",
        reason: "invalid-trigger",
        message: res.message,
      };
    }
    triggerSummary = res.trigger;
  }

  return {
    status: "ok",
    ...(evalSummary !== undefined ? { eval: evalSummary } : {}),
    ...(benchmarkSummary !== undefined ? { benchmark: benchmarkSummary } : {}),
    ...(triggerSummary !== undefined ? { trigger: triggerSummary } : {}),
  };
};

const parseFlags = (
  args: string[],
  allowed: readonly string[],
): Record<string, string> => {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) {
      throw new CliUsageError(`未知の引数です: ${arg}`);
    }
    if (!allowed.includes(arg)) {
      throw new CliUsageError(`未知のオプションです: ${arg}`);
    }
    if (arg in result) {
      throw new CliUsageError(`${arg} は 1 回だけ指定してください`);
    }
    i++;
    if (i >= args.length || args[i] === "") {
      throw new CliUsageError(`${arg} に有効な値がありません`);
    }
    result[arg] = args[i];
  }
  return result;
};

const main = (): void => {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand) {
    process.stderr.write(
      "eval-cli: サブコマンド (resolve-output-dir | next-iteration | summarize) を指定してください\n",
    );
    process.exit(2);
  }

  try {
    if (subcommand === "resolve-output-dir") {
      const flags = parseFlags(rest, [
        "--repo-root",
        "--settings",
        "--user-dir",
      ]);
      const result = resolveOutputDir({
        repoRoot: flags["--repo-root"] ?? process.cwd(),
        settingsPath: flags["--settings"],
        userDir: flags["--user-dir"],
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exit(result.status === "ok" ? 0 : 1);
    }

    if (subcommand === "next-iteration") {
      const flags = parseFlags(rest, ["--output-dir", "--skill"]);
      const outputDir = flags["--output-dir"];
      const skill = flags["--skill"];
      if (!outputDir || !skill) {
        throw new CliUsageError(
          "next-iteration には --output-dir と --skill が必須です",
        );
      }
      if (!SKILL_NAME_PATTERN.test(skill)) {
        throw new CliUsageError(`不正なスキル名です: ${skill}`);
      }
      const result = nextIteration({ outputDir, skill });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exit(0);
    }

    if (subcommand === "summarize") {
      const flags = parseFlags(rest, ["--benchmark", "--trigger"]);
      if (!flags["--benchmark"] && !flags["--trigger"]) {
        throw new CliUsageError(
          "summarize には --benchmark または --trigger の少なくとも 1 つが必要です",
        );
      }
      const result = summarize({
        benchmarkPath: flags["--benchmark"],
        triggerPath: flags["--trigger"],
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exit(result.status === "ok" ? 0 : 1);
    }

    throw new CliUsageError(`未知のサブコマンドです: ${subcommand}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`eval-cli: ${msg}\n`);
    process.exit(2);
  }
};

if (isDirectRun(import.meta.url)) {
  main();
}
