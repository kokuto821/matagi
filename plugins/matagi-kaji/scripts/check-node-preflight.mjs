#!/usr/bin/env node
/**
 * Node 実行環境が matagi スクリプトの要件（Node v22.6+ かつ --experimental-strip-types 対応）を
 * 満たすかを決定論的に判定する preflight スクリプト。
 * Node 22.6 未満でも動作させるため、型注釈を持たない素の ESM (.mjs) で実装する。
 *
 * 使い方: node check-node-preflight.mjs [--min <major.minor.patch>]
 * 出力 (stdout, JSON 1行):
 *   { ok: boolean, nodeVersion: string, minVersion: string, stripTypesSupported: boolean, reason?: string }
 * 終了コード: 0 = 実行可 / 1 = 要件未達（実行不可）/ 2 = 引数エラー（stderr のみ出力）
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MIN_VERSION = "22.6.0";
// プレリリース・ビルドメタデータは数値3要素のみで判定する（nightly/rc 等の 22.6.0+ 環境でも
// 実際のプローブ実行で strip-types 可否を最終確認するため、バージョン比較では門前払いしない）。
const SEMVER_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const LEADING_V_PATTERN = /^v/;
const CLI_ARGV_START_INDEX = 2;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_SOURCE = "const ok: number = 1; void ok;\n";

export const parseSemver = (raw) => {
  if (typeof raw !== "string") {
    return null;
  }
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (match === null) {
    return null;
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return [major, minor, patch];
};

export const isVersionAtLeast = (current, min) => {
  for (let i = 0; i < 3; i += 1) {
    if (current[i] > min[i]) {
      return true;
    }
    if (current[i] < min[i]) {
      return false;
    }
  }
  return true;
};

// Node v22.6.0〜v22.13.x は --eval (-e) での TS 構文に未対応（v22.14.0+ で対応）のため、
// 一時ディレクトリに極小の .mts ファイルを書き出して実行することで全 v22.6.0+ を実態どおり検証する。
export const probeNodeStripTypes = (execPath = process.execPath) => {
  let tempDir;
  try {
    tempDir = mkdtempSync(join(tmpdir(), "matagi-preflight-"));
    const probeFile = join(tempDir, "probe.mts");
    writeFileSync(probeFile, PROBE_SOURCE, "utf8");

    const result = spawnSync(
      execPath,
      ["--experimental-strip-types", probeFile],
      {
        encoding: "utf8",
        timeout: PROBE_TIMEOUT_MS,
      },
    );
    if (result.error) {
      return {
        supported: false,
        detail: result.error.message,
      };
    }
    if (result.signal) {
      return {
        supported: false,
        detail: `terminated by signal ${result.signal}`,
      };
    }
    if (result.status !== 0) {
      const stderr = (result.stderr ?? "").trim();
      return {
        supported: false,
        detail: stderr || `exit status ${String(result.status)}`,
      };
    }
    return { supported: true };
  } catch (err) {
    return {
      supported: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (tempDir !== undefined) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // 一時ディレクトリの掃除失敗は判定結果に影響させない
      }
    }
  }
};

export const evaluatePreflight = ({
  nodeVersion,
  minVersion = DEFAULT_MIN_VERSION,
  probeStripTypes = probeNodeStripTypes,
} = {}) => {
  const parsedCurrent = parseSemver(nodeVersion);
  const parsedMin = parseSemver(minVersion);

  if (parsedCurrent === null) {
    return {
      ok: false,
      nodeVersion: String(nodeVersion),
      minVersion: String(minVersion),
      stripTypesSupported: false,
      reason: `Node バージョンを解析できません: ${String(nodeVersion)}`,
    };
  }
  if (parsedMin === null) {
    return {
      ok: false,
      nodeVersion: String(nodeVersion),
      minVersion: String(minVersion),
      stripTypesSupported: false,
      reason: `最小バージョン指定が不正です: ${String(minVersion)}`,
    };
  }

  if (!isVersionAtLeast(parsedCurrent, parsedMin)) {
    return {
      ok: false,
      nodeVersion,
      minVersion,
      stripTypesSupported: false,
      reason: `Node ${nodeVersion} は必要バージョン ${minVersion} 未満です`,
    };
  }

  const probe = probeStripTypes();
  if (!probe.supported) {
    return {
      ok: false,
      nodeVersion,
      minVersion,
      stripTypesSupported: false,
      reason: `--experimental-strip-types を実行できません: ${probe.detail ?? "unknown error"}`,
    };
  }

  return {
    ok: true,
    nodeVersion,
    minVersion,
    stripTypesSupported: true,
  };
};

export const runCli = (
  args,
  {
    nodeVersion = process.versions.node,
    probeStripTypes = probeNodeStripTypes,
    writeStdout = (text) => process.stdout.write(text),
    writeStderr = (text) => process.stderr.write(text),
  } = {},
) => {
  let minVersion = DEFAULT_MIN_VERSION;
  let hasMinOption = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--min") {
      if (hasMinOption) {
        writeStderr("error: --min は複数回指定できません\n");
        return 2;
      }
      const value = args[i + 1];
      if (value === undefined || value.startsWith("-")) {
        writeStderr(
          "error: --min には semver（例: 22.6.0）を指定してください\n",
        );
        return 2;
      }
      const trimmed = value.trim();
      if (parseSemver(trimmed) === null) {
        writeStderr(`error: --min の値が不正な semver です: ${value}\n`);
        return 2;
      }
      minVersion = trimmed.replace(LEADING_V_PATTERN, "");
      hasMinOption = true;
      i += 1;
      continue;
    }
    writeStderr(`error: 未知の引数です: ${arg}\n`);
    return 2;
  }

  const result = evaluatePreflight({
    nodeVersion,
    minVersion,
    probeStripTypes,
  });
  writeStdout(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
};

// Node 22.6 未満互換のため、TypeScript 製の共通 is-direct-run.ts を import せずインライン実装する。
const isDirectRun = () => {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isDirectRun()) {
  process.exitCode = runCli(process.argv.slice(CLI_ARGV_START_INDEX));
}
