#!/usr/bin/env -S node --experimental-strip-types
/**
 * コミットメッセージの 1 行目が commit スキルの書式
 * `#<issue番号|x> <prefix>: <理由>のため<行為>する` に沿うかを検査し、結果を JSON 1 行で標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types check-message.ts [--issue <n|x>] <message>
 * 終了コード: 0 = 有効 / 1 = 無効 / 2 = 使い方の誤り（stderr にメッセージ、stdout は空）。
 */

import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const PREFIXES = [
  "feat",
  "fix",
  "refactor",
  "style",
  "test",
  "docs",
  "chore",
  "remove",
  "rename",
] as const;

export type CheckResult = { valid: true } | { valid: false; errors: string[] };

const MESSAGE_PATTERN = new RegExp(
  `^#(\\d+|x) (${PREFIXES.join("|")}): .+のため.+する$`,
);

const ISSUE_PATTERN = /^(\d+|x)$/;

/** 1 行目のみを検査する。純関数。expectedIssue があれば `#` 直後の値との完全一致も要求する。 */
export const checkMessage = (
  message: string,
  expectedIssue?: string,
): CheckResult => {
  const firstLine = message.split(/\r?\n/)[0];
  const match = MESSAGE_PATTERN.exec(firstLine);
  if (!match) {
    return {
      valid: false,
      errors: [
        `1 行目が書式 "#<issue番号|x> <prefix>: <理由>のため<行為>する" に沿っていません（prefix: ${PREFIXES.join(", ")}）`,
      ],
    };
  }
  if (expectedIssue !== undefined && match[1] !== expectedIssue) {
    return {
      valid: false,
      errors: [
        `issue 番号が期待値と一致しません: 期待 #${expectedIssue} / 実際 #${match[1]}`,
      ],
    };
  }
  return { valid: true };
};

const isDirectRun = (): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
};

const usageError = (reason: string): never => {
  process.stderr.write(
    `check-message: ${reason}\n使い方: check-message.ts [--issue <n|x>] <message>\n`,
  );
  process.exit(2);
};

const main = (): void => {
  const args = process.argv.slice(2);
  let issue: string | undefined;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--issue") {
      i++;
      if (i >= args.length) usageError("--issue に値がありません");
      if (issue !== undefined)
        usageError("--issue は 1 回だけ指定してください");
      if (!ISSUE_PATTERN.test(args[i])) {
        usageError(`--issue は数字または x で指定してください: ${args[i]}`);
      }
      issue = args[i];
    } else if (arg.startsWith("--")) {
      usageError(`未知のオプションです: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length !== 1) usageError("メッセージを 1 つ指定してください");

  const result = checkMessage(positional[0], issue);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.valid ? 0 : 1);
};

if (isDirectRun()) {
  main();
}
