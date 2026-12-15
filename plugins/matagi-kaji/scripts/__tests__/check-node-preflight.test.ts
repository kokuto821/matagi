import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_MIN_VERSION,
  evaluatePreflight,
  isVersionAtLeast,
  parseSemver,
  probeNodeStripTypes,
  runCli,
} from "../check-node-preflight.mjs";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(THIS_DIR, "..", "check-node-preflight.mjs");

const runScript = (args: string[]) =>
  spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
  });

describe("parseSemver", () => {
  test.each([
    ["22.6.0", [22, 6, 0]],
    ["v24.14.1", [24, 14, 1]],
    [" 22.6.0 ", [22, 6, 0]],
    ["0.0.0", [0, 0, 0]],
    ["22.6.0-rc.1", [22, 6, 0]],
    ["v23.0.0-nightly20240101+abc", [23, 0, 0]],
  ])("有効な semver (%s) を数値3要素へ解析できる", (input, expected) => {
    expect(parseSemver(input)).toStrictEqual(expected);
  });

  test.each([
    [""],
    ["22.6"],
    ["abc"],
    ["22.x.0"],
    ["22.6.0.1"],
    ["022.6.0"],
    ["22.06.0"],
    ["999999999999999999999.0.0"],
    [null as unknown as string],
    [undefined as unknown as string],
    [123 as unknown as string],
  ])("不正または非文字列の入力 (%s) は null を返す", (input) => {
    expect(parseSemver(input)).toBeNull();
  });
});

describe("isVersionAtLeast", () => {
  test.each([
    [[22, 6, 0], [22, 6, 0], true],
    [[22, 6, 1], [22, 6, 0], true],
    [[22, 10, 0], [22, 6, 0], true],
    [[23, 0, 0], [22, 6, 0], true],
    [[22, 5, 99], [22, 6, 0], false],
    [[20, 11, 0], [22, 6, 0], false],
    [[9, 99, 0], [22, 6, 0], false],
  ] as const)("current=%j min=%j -> %s", (current, min, expected) => {
    expect(isVersionAtLeast(current, min)).toBe(expected);
  });
});

describe("probeNodeStripTypes", () => {
  test("現在の Node 実行ファイルで .mts プローブが成功する", () => {
    expect(probeNodeStripTypes(process.execPath)).toStrictEqual({
      supported: true,
    });
  });

  test("存在しない実行ファイルでは supported: false とエラー詳細を返す", () => {
    const res = probeNodeStripTypes("/nonexistent/matagi-node-binary");
    expect(res.supported).toBe(false);
    expect(res.detail).toBeTruthy();
  });

  test("非ゼロ終了するコマンドでは supported: false を返す", () => {
    const res = probeNodeStripTypes("/bin/false");
    expect(res.supported).toBe(false);
    expect(res.detail).toContain("exit status");
  });
});

describe("evaluatePreflight", () => {
  test("バージョン条件を満たし strip-types プローブが成功すると ok: true", () => {
    const result = evaluatePreflight({
      nodeVersion: "22.6.0",
      minVersion: DEFAULT_MIN_VERSION,
      probeStripTypes: () => ({ supported: true }),
    });
    expect(result).toStrictEqual({
      ok: true,
      nodeVersion: "22.6.0",
      minVersion: "22.6.0",
      stripTypesSupported: true,
    });
  });

  test("バージョン未満のときはプローブせず ok: false を返す", () => {
    let probed = false;
    const result = evaluatePreflight({
      nodeVersion: "20.11.0",
      minVersion: "22.6.0",
      probeStripTypes: () => {
        probed = true;
        return { supported: true };
      },
    });
    expect(probed).toBe(false);
    expect(result.ok).toBe(false);
    expect(result.stripTypesSupported).toBe(false);
    expect(result.reason).toContain("22.6.0");
  });

  test("バージョン条件を満たしても strip-types プローブが失敗すると ok: false", () => {
    const result = evaluatePreflight({
      nodeVersion: "22.6.0",
      minVersion: "22.6.0",
      probeStripTypes: () => ({
        supported: false,
        detail: "bad option: --experimental-strip-types",
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.stripTypesSupported).toBe(false);
    expect(result.reason).toContain("--experimental-strip-types");
  });

  test("probe 失敗で detail 省略時は unknown error を使う", () => {
    const result = evaluatePreflight({
      nodeVersion: "22.6.0",
      minVersion: "22.6.0",
      probeStripTypes: () => ({ supported: false }),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("unknown error");
  });

  test("不正な nodeVersion / minVersion や引数省略は ok: false を返す", () => {
    const badNode = evaluatePreflight({
      nodeVersion: "invalid",
      minVersion: "22.6.0",
      probeStripTypes: () => ({ supported: true }),
    });
    expect(badNode.ok).toBe(false);
    expect(badNode.reason).toContain("invalid");

    const badMin = evaluatePreflight({
      nodeVersion: "22.6.0",
      minVersion: "bad",
      probeStripTypes: () => ({ supported: true }),
    });
    expect(badMin.ok).toBe(false);
    expect(badMin.reason).toContain("bad");

    const omitted = evaluatePreflight();
    expect(omitted.ok).toBe(false);
  });
});

describe("runCli", () => {
  test("正常終了時は JSON 1行を stdout に出力し exit 0", () => {
    let stdout = "";
    let stderr = "";
    const code = runCli([], {
      nodeVersion: "24.0.0",
      probeStripTypes: () => ({ supported: true }),
      writeStdout: (s: string) => {
        stdout += s;
      },
      writeStderr: (s: string) => {
        stderr += s;
      },
    });
    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.endsWith("\n")).toBe(true);
    expect(stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(stdout.trim())).toStrictEqual({
      ok: true,
      nodeVersion: "24.0.0",
      minVersion: "22.6.0",
      stripTypesSupported: true,
    });
  });

  test("バージョン未満またはプローブ失敗時は exit 1 と ok: false JSON を返す", () => {
    let stdout = "";
    let stderr = "";
    const code = runCli(["--min", " v22.6.0 "], {
      nodeVersion: "20.11.0",
      probeStripTypes: () => ({ supported: true }),
      writeStdout: (s: string) => {
        stdout += s;
      },
      writeStderr: (s: string) => {
        stderr += s;
      },
    });
    expect(code).toBe(1);
    expect(stderr).toBe("");
    const parsed = JSON.parse(stdout.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.minVersion).toBe("22.6.0");

    let stdout2 = "";
    const code2 = runCli([], {
      nodeVersion: "24.0.0",
      probeStripTypes: () => ({ supported: false, detail: "disabled" }),
      writeStdout: (s: string) => {
        stdout2 += s;
      },
      writeStderr: () => {},
    });
    expect(code2).toBe(1);
    expect(JSON.parse(stdout2.trim()).ok).toBe(false);
  });

  test("未知オプション・不正な --min・値欠落・ハイフン始まり値・重複 --min は exit 2", () => {
    const cases: string[][] = [
      ["--unknown"],
      ["--min", "not-a-semver"],
      ["--min"],
      ["--min", "--other"],
      ["--min", "20.0.0", "--min", "22.6.0"],
    ];
    for (const args of cases) {
      let stdout = "";
      let stderr = "";
      const code = runCli(args, {
        nodeVersion: "24.0.0",
        probeStripTypes: () => ({ supported: true }),
        writeStdout: (s: string) => {
          stdout += s;
        },
        writeStderr: (s: string) => {
          stderr += s;
        },
      });
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr.length).toBeGreaterThan(0);
    }
  });
});

describe("CLI プロセス実行", () => {
  test("既定引数で実行すると現在の Node 環境を検証し exit 0 + JSON 1行を返す", () => {
    const res = runScript([]);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
    expect(res.stdout.endsWith("\n")).toBe(true);
    expect(res.stdout.trimEnd().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(res.stdout.trim());
    expect(parsed.ok).toBe(true);
    expect(parsed.minVersion).toBe("22.6.0");
    expect(parsed.stripTypesSupported).toBe(true);
  });

  test("現在の Node より高い --min を指定すると exit 1 + ok: false を返す", () => {
    const res = runScript(["--min", "99.0.0"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toBe("");
    const parsed = JSON.parse(res.stdout.trim());
    expect(parsed.ok).toBe(false);
    expect(parsed.minVersion).toBe("99.0.0");
    expect(parsed.stripTypesSupported).toBe(false);
  });

  test("不正なオプションで exit 2 + stderr を返す", () => {
    const res = runScript(["--invalid-flag"]);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");
    expect(res.stderr.length).toBeGreaterThan(0);
  });
});
