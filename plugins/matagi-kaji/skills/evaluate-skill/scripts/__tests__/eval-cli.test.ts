import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nextIteration, resolveOutputDir, summarize } from "../eval-cli.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH = resolve(__dirname, "../eval-cli.ts");

const runCli = (
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): { status: number; stdout: string; stderr: string } => {
  try {
    const stdout = execFileSync(
      process.execPath,
      ["--experimental-strip-types", CLI_PATH, ...args],
      {
        cwd,
        env,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { status: 0, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
};

describe("evaluate-skill CLI", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "eval-cli-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("resolveOutputDir", () => {
    it("ユーザー指定があり plugins/ 配下でなければ ok を返す", () => {
      const result = resolveOutputDir({
        repoRoot: tempDir,
        userDir: "docs/eval-out",
      });
      expect(result).toEqual({
        status: "ok",
        source: "user",
        outputDir: "docs/eval-out",
        resolvedDir: resolve(tempDir, "docs/eval-out"),
        underPlugins: false,
      });
    });

    it("設定ファイルが不正でもユーザー指定が優先される", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        "{ invalid json",
      );
      const result = resolveOutputDir({
        repoRoot: tempDir,
        userDir: "custom-out",
      });
      expect(result.status).toBe("ok");
      if (result.status === "ok") {
        expect(result.source).toBe("user");
        expect(result.outputDir).toBe("custom-out");
      }
    });

    it("ユーザー指定が plugins/ 配下なら under-plugins で needs-confirm を返す", () => {
      const result = resolveOutputDir({
        repoRoot: tempDir,
        userDir: "plugins/matagi-kaji/out",
      });
      expect(result.status).toBe("needs-confirm");
      if (result.status === "needs-confirm") {
        expect(result.reason).toBe("under-plugins");
        expect(result.underPlugins).toBe(true);
      }
    });

    it("設定ファイルの evalOutputDir が有効なら ok を返す", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        JSON.stringify({ evalOutputDir: "my-evals" }),
      );
      const result = resolveOutputDir({ repoRoot: tempDir });
      expect(result).toEqual({
        status: "ok",
        source: "settings",
        outputDir: "my-evals",
        resolvedDir: resolve(tempDir, "my-evals"),
        underPlugins: false,
      });
    });

    it("設定ファイルの evalOutputDir が plugins/ 配下なら under-plugins を返す", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        JSON.stringify({ evalOutputDir: "plugins" }),
      );
      const result = resolveOutputDir({ repoRoot: tempDir });
      expect(result.status).toBe("needs-confirm");
      if (result.status === "needs-confirm") {
        expect(result.reason).toBe("under-plugins");
      }
    });

    it("設定ファイルが JSON 構文エラーなら abort を返す", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        "{ broken",
      );
      const result = resolveOutputDir({ repoRoot: tempDir });
      expect(result.status).toBe("abort");
      if (result.status === "abort") {
        expect(result.reason).toBe("invalid-settings");
      }
    });

    it("設定ファイルの evalOutputDir が空文字または文字列以外なら abort を返す", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      for (const bad of ["", "   ", 123, null, true, []]) {
        writeFileSync(
          join(tempDir, ".claude/matagi-kaji-settings.json"),
          JSON.stringify({ evalOutputDir: bad }),
        );
        const result = resolveOutputDir({ repoRoot: tempDir });
        expect(result.status).toBe("abort");
      }
    });

    it("設定ファイルが無いまたはキーが無い場合は既定 eval-result の確認を返す", () => {
      const noFile = resolveOutputDir({ repoRoot: tempDir });
      expect(noFile.status).toBe("needs-confirm");
      if (noFile.status === "needs-confirm") {
        expect(noFile.reason).toBe("default-output-dir");
        expect(noFile.outputDir).toBe("eval-result");
      }

      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        JSON.stringify({ otherKey: "x" }),
      );
      const noKey = resolveOutputDir({ repoRoot: tempDir });
      expect(noKey.status).toBe("needs-confirm");
      if (noKey.status === "needs-confirm") {
        expect(noKey.reason).toBe("default-output-dir");
      }
    });

    it("絶対パス指定でも plugins/ 配下判定が正しく動く", () => {
      const outsideAbs = resolve(tempDir, "abs-eval-out");
      const okRes = resolveOutputDir({
        repoRoot: tempDir,
        userDir: outsideAbs,
      });
      expect(okRes).toEqual({
        status: "ok",
        source: "user",
        outputDir: outsideAbs,
        resolvedDir: outsideAbs,
        underPlugins: false,
      });

      const insidePluginsAbs = resolve(tempDir, "plugins/matagi-kaji/evals");
      const ngRes = resolveOutputDir({
        repoRoot: tempDir,
        userDir: insidePluginsAbs,
      });
      expect(ngRes.status).toBe("needs-confirm");
      if (ngRes.status === "needs-confirm") {
        expect(ngRes.reason).toBe("under-plugins");
        expect(ngRes.underPlugins).toBe(true);
      }
    });

    it("設定ファイルのルートが JSON オブジェクト以外なら abort を返す", () => {
      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      for (const nonObject of [[], "str", 123, null, true]) {
        writeFileSync(
          join(tempDir, ".claude/matagi-kaji-settings.json"),
          JSON.stringify(nonObject),
        );
        const result = resolveOutputDir({ repoRoot: tempDir });
        expect(result.status).toBe("abort");
        if (result.status === "abort") {
          expect(result.reason).toBe("invalid-settings");
        }
      }
    });

    it("先頭の ~ および ~/ を os.homedir() に展開して解決する", () => {
      const home = homedir();
      const bareRes = resolveOutputDir({
        repoRoot: tempDir,
        userDir: "~",
      });
      expect(bareRes.status).toBe("ok");
      if (bareRes.status === "ok") {
        expect(bareRes.resolvedDir).toBe(home);
      }

      const subRes = resolveOutputDir({
        repoRoot: tempDir,
        userDir: "~/my-evals",
      });
      expect(subRes.status).toBe("ok");
      if (subRes.status === "ok") {
        expect(subRes.resolvedDir).toBe(resolve(home, "my-evals"));
      }

      mkdirSync(join(tempDir, ".claude"), { recursive: true });
      writeFileSync(
        join(tempDir, ".claude/matagi-kaji-settings.json"),
        JSON.stringify({ evalOutputDir: "~/settings-evals" }),
      );
      const settingsRes = resolveOutputDir({ repoRoot: tempDir });
      expect(settingsRes.status).toBe("ok");
      if (settingsRes.status === "ok") {
        expect(settingsRes.resolvedDir).toBe(resolve(home, "settings-evals"));
      }
    });
  });

  describe("nextIteration", () => {
    it("iterations/<skill>/ が無ければ 1 を返す", () => {
      const result = nextIteration({
        outputDir: tempDir,
        skill: "my-skill",
      });
      expect(result.nextIteration).toBe(1);
      expect(result.existingIterations).toEqual([]);
      expect(result.iterationDir).toBe(
        join(tempDir, "iterations/my-skill/iteration-1"),
      );
    });

    it("既存の iteration-N の最大値 + 1 を返す（無関係なファイルは無視）", () => {
      const iterRoot = join(tempDir, "iterations/my-skill");
      mkdirSync(join(iterRoot, "iteration-1"), { recursive: true });
      mkdirSync(join(iterRoot, "iteration-3"), { recursive: true });
      mkdirSync(join(iterRoot, "iteration-10"), { recursive: true });
      mkdirSync(join(iterRoot, "other-dir"), { recursive: true });
      writeFileSync(join(iterRoot, "iteration-99"), "not a dir");

      const result = nextIteration({
        outputDir: tempDir,
        skill: "my-skill",
      });
      expect(result.existingIterations).toEqual([1, 3, 10]);
      expect(result.nextIteration).toBe(11);
    });

    it("outputDir の先頭 ~/ を os.homedir() に展開する", () => {
      const iterRoot = join(tempDir, "evals/iterations/my-skill");
      mkdirSync(join(iterRoot, "iteration-2"), { recursive: true });
      const res = runCli(
        ["next-iteration", "--output-dir", "~/evals", "--skill", "my-skill"],
        undefined,
        { ...process.env, HOME: tempDir },
      );
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.nextIteration).toBe(3);
      expect(parsed.iterationDir).toBe(join(iterRoot, "iteration-3"));
    });
  });

  describe("summarize", () => {
    it("benchmark の合否（90% 境界）・ケース別集計・平均・差分・乖離フラグを算出する", () => {
      const benchmarkPath = join(tempDir, "benchmark.json");
      writeFileSync(
        benchmarkPath,
        JSON.stringify({
          runs: [
            {
              eval_id: 1,
              configuration: "with_skill",
              run_number: 1,
              result: {
                pass_rate: 1.0,
                passed: 5,
                failed: 0,
                total: 5,
                time_seconds: 20.0,
                tokens: 50000,
              },
            },
            {
              eval_id: 1,
              configuration: "without_skill",
              run_number: 1,
              result: {
                pass_rate: 0.4,
                passed: 2,
                failed: 3,
                total: 5,
                time_seconds: 15.0,
                tokens: 40000,
              },
            },
            {
              eval_id: 2,
              configuration: "with_skill",
              run_number: 1,
              result: {
                pass_rate: 0.8,
                passed: 4,
                failed: 1,
                total: 5,
                time_seconds: 30.0,
                tokens: 60000,
              },
            },
            {
              eval_id: 2,
              configuration: "without_skill",
              run_number: 1,
              result: {
                pass_rate: 0.6,
                passed: 3,
                failed: 2,
                total: 5,
                time_seconds: 20.0,
                tokens: 45000,
              },
            },
          ],
        }),
      );

      const res = summarize({ benchmarkPath });
      expect(res.status).toBe("ok");
      if (res.status === "ok" && res.eval && res.benchmark) {
        expect(res.eval.withSkill).toEqual({
          passed: 9,
          total: 10,
          rate: 0.9,
          percent: 90,
        });
        expect(res.eval.withoutSkill).toEqual({
          passed: 5,
          total: 10,
          rate: 0.5,
          percent: 50,
        });
        expect(res.eval.verdict).toBe("PASS");
        expect(res.eval.cases).toEqual([
          {
            evalId: "1",
            withSkill: { passed: 5, total: 5 },
            withoutSkill: { passed: 2, total: 5 },
          },
          {
            evalId: "2",
            withSkill: { passed: 4, total: 5 },
            withoutSkill: { passed: 3, total: 5 },
          },
        ]);
        expect(res.benchmark.delta.passRateFormatted).toBe("+0.40");
        expect(res.benchmark.delta.timeSecondsFormatted).toBe("+7.5");
        expect(res.benchmark.delta.tokensFormatted).toBe("+12500");
        expect(res.benchmark.passRateDiscrepancy).toBe(false);
      }
    });

    it("スキルあり合格率が 90% 未満なら FAIL と判定する", () => {
      const benchmarkPath = join(tempDir, "benchmark-fail.json");
      writeFileSync(
        benchmarkPath,
        JSON.stringify({
          runs: [
            {
              eval_id: 1,
              configuration: "with_skill",
              result: {
                pass_rate: 0.89,
                passed: 17,
                failed: 2,
                total: 19,
                time_seconds: 10,
                tokens: 1000,
              },
            },
            {
              eval_id: 1,
              configuration: "without_skill",
              result: {
                pass_rate: 0.5,
                passed: 1,
                failed: 1,
                total: 2,
                time_seconds: 10,
                tokens: 1000,
              },
            },
          ],
        }),
      );
      const res = summarize({ benchmarkPath });
      expect(res.status).toBe("ok");
      if (res.status === "ok" && res.eval) {
        expect(res.eval.verdict).toBe("FAIL");
      }
    });

    it("trigger results.json の正例・負例と合否を集計する", () => {
      const triggerPath = join(tempDir, "results.json");
      writeFileSync(
        triggerPath,
        JSON.stringify({
          history: [
            {
              iteration: 1,
              train_results: [
                {
                  query: "pos-1",
                  should_trigger: true,
                  triggers: 3,
                  runs: 3,
                  pass: true,
                },
                {
                  query: "pos-2",
                  should_trigger: true,
                  triggers: 1,
                  runs: 3,
                  pass: false,
                },
              ],
              test_results: [
                {
                  query: "neg-1",
                  should_trigger: false,
                  triggers: 0,
                  runs: 3,
                  pass: true,
                },
              ],
            },
          ],
        }),
      );

      const res = summarize({ triggerPath });
      expect(res.status).toBe("ok");
      if (res.status === "ok" && res.trigger) {
        expect(res.trigger.totalQueries).toBe(3);
        expect(res.trigger.passedQueries).toBe(2);
        expect(res.trigger.failedQueries).toBe(1);
        expect(res.trigger.positive).toEqual({ total: 2, passed: 1 });
        expect(res.trigger.negative).toEqual({ total: 1, passed: 1 });
        expect(res.trigger.queries.map((q) => q.verdict)).toEqual([
          "合格",
          "不合格",
          "合格",
        ]);
      }
    });

    it("合算 pass 率と run 平均の差があるとき passRateDiscrepancy が true になる", () => {
      const benchmarkPath = join(tempDir, "benchmark-discrepancy.json");
      writeFileSync(
        benchmarkPath,
        JSON.stringify({
          runs: [
            {
              eval_id: 1,
              configuration: "with_skill",
              result: {
                pass_rate: 1.0,
                passed: 1,
                total: 1,
                time_seconds: 10,
                tokens: 1000,
              },
            },
            {
              eval_id: 2,
              configuration: "with_skill",
              result: {
                pass_rate: 0.0,
                passed: 0,
                total: 9,
                time_seconds: 10,
                tokens: 1000,
              },
            },
            {
              eval_id: 1,
              configuration: "without_skill",
              result: {
                pass_rate: 0.5,
                passed: 1,
                total: 2,
                time_seconds: 10,
                tokens: 1000,
              },
            },
          ],
        }),
      );
      const res = summarize({ benchmarkPath });
      expect(res.status).toBe("ok");
      if (res.status === "ok" && res.benchmark && res.eval) {
        expect(res.eval.withSkill.percent).toBe(10);
        expect(res.benchmark.withSkill.passRatePercent).toBe(50);
        expect(res.benchmark.passRateDiscrepancy).toBe(true);
      }
    });

    it("passed > total や pass_rate が [0,1] 範囲外の benchmark は invalid を返す", () => {
      const overPassedPath = join(tempDir, "benchmark-over.json");
      writeFileSync(
        overPassedPath,
        JSON.stringify({
          runs: [
            {
              eval_id: 1,
              configuration: "with_skill",
              result: {
                pass_rate: 1.0,
                passed: 6,
                total: 5,
                time_seconds: 10,
                tokens: 1000,
              },
            },
            {
              eval_id: 1,
              configuration: "without_skill",
              result: {
                pass_rate: 0.5,
                passed: 1,
                total: 2,
                time_seconds: 10,
                tokens: 1000,
              },
            },
          ],
        }),
      );
      const overRes = summarize({ benchmarkPath: overPassedPath });
      expect(overRes.status).toBe("invalid");

      for (const badRate of [-0.1, 1.1]) {
        const badRatePath = join(tempDir, `benchmark-rate-${badRate}.json`);
        writeFileSync(
          badRatePath,
          JSON.stringify({
            runs: [
              {
                eval_id: 1,
                configuration: "with_skill",
                result: {
                  pass_rate: badRate,
                  passed: 1,
                  total: 2,
                  time_seconds: 10,
                  tokens: 1000,
                },
              },
              {
                eval_id: 1,
                configuration: "without_skill",
                result: {
                  pass_rate: 0.5,
                  passed: 1,
                  total: 2,
                  time_seconds: 10,
                  tokens: 1000,
                },
              },
            ],
          }),
        );
        const rateRes = summarize({ benchmarkPath: badRatePath });
        expect(rateRes.status).toBe("invalid");
      }
    });

    it("不正・空の benchmark / trigger JSON は invalid を返し CLI は exit 1 になる", () => {
      const emptyBenchmark = join(tempDir, "empty-benchmark.json");
      writeFileSync(emptyBenchmark, JSON.stringify({ runs: [] }));
      expect(summarize({ benchmarkPath: emptyBenchmark }).status).toBe(
        "invalid",
      );
      expect(runCli(["summarize", "--benchmark", emptyBenchmark]).status).toBe(
        1,
      );

      const brokenBenchmark = join(tempDir, "broken-benchmark.json");
      writeFileSync(brokenBenchmark, "{ broken");
      expect(summarize({ benchmarkPath: brokenBenchmark }).status).toBe(
        "invalid",
      );
      expect(runCli(["summarize", "--benchmark", brokenBenchmark]).status).toBe(
        1,
      );

      const emptyTrigger = join(tempDir, "empty-trigger.json");
      writeFileSync(emptyTrigger, JSON.stringify([]));
      expect(summarize({ triggerPath: emptyTrigger }).status).toBe("invalid");
      expect(runCli(["summarize", "--trigger", emptyTrigger]).status).toBe(1);

      const brokenTrigger = join(tempDir, "broken-trigger.json");
      writeFileSync(brokenTrigger, "{ broken");
      expect(summarize({ triggerPath: brokenTrigger }).status).toBe("invalid");
      expect(runCli(["summarize", "--trigger", brokenTrigger]).status).toBe(1);
    });

    it("--benchmark と --trigger を同時に指定して両方集計でき ~/ も展開する", () => {
      const benchmarkPath = join(tempDir, "both-benchmark.json");
      writeFileSync(
        benchmarkPath,
        JSON.stringify({
          runs: [
            {
              eval_id: 1,
              configuration: "with_skill",
              result: {
                pass_rate: 1.0,
                passed: 2,
                total: 2,
                time_seconds: 10,
                tokens: 1000,
              },
            },
            {
              eval_id: 1,
              configuration: "without_skill",
              result: {
                pass_rate: 0.5,
                passed: 1,
                total: 2,
                time_seconds: 10,
                tokens: 1000,
              },
            },
          ],
        }),
      );
      const triggerPath = join(tempDir, "both-trigger.json");
      writeFileSync(
        triggerPath,
        JSON.stringify([
          { query: "q1", should_trigger: true, triggers: 3, runs: 3 },
        ]),
      );

      const res = runCli(
        [
          "summarize",
          "--benchmark",
          "~/both-benchmark.json",
          "--trigger",
          "~/both-trigger.json",
        ],
        undefined,
        { ...process.env, HOME: tempDir },
      );
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.status).toBe("ok");
      expect(parsed.eval.verdict).toBe("PASS");
      expect(parsed.benchmark).toBeDefined();
      expect(parsed.trigger.totalQueries).toBe(1);
    });
  });

  describe("CLI 実行", () => {
    it("exit 0 / 1 / 2 と stdout/stderr 契約を守る", () => {
      const okRes = runCli([
        "resolve-output-dir",
        "--repo-root",
        tempDir,
        "--user-dir",
        "out",
      ]);
      expect(okRes.status).toBe(0);
      expect(okRes.stderr).toBe("");
      expect(JSON.parse(okRes.stdout.trim()).status).toBe("ok");

      const confirmRes = runCli(["resolve-output-dir", "--repo-root", tempDir]);
      expect(confirmRes.status).toBe(1);
      expect(confirmRes.stderr).toBe("");
      expect(JSON.parse(confirmRes.stdout.trim()).status).toBe("needs-confirm");

      const usageRes = runCli(["unknown-cmd"]);
      expect(usageRes.status).toBe(2);
      expect(usageRes.stdout).toBe("");
      expect(usageRes.stderr).not.toBe("");

      const ioRes = runCli([
        "summarize",
        "--benchmark",
        join(tempDir, "missing.json"),
      ]);
      expect(ioRes.status).toBe(2);
      expect(ioRes.stdout).toBe("");
      expect(ioRes.stderr).not.toBe("");

      for (const badSkill of [".", "..", "a/b", "a\\b"]) {
        const badSkillRes = runCli([
          "next-iteration",
          "--output-dir",
          tempDir,
          "--skill",
          badSkill,
        ]);
        expect(badSkillRes.status).toBe(2);
        expect(badSkillRes.stdout).toBe("");
        expect(badSkillRes.stderr).not.toBe("");
      }
    });
  });
});
