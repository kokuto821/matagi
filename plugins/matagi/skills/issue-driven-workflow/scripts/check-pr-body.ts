#!/usr/bin/env -S node --experimental-strip-types
/**
 * PR 本文の issue 参照が issue-driven-workflow の規則に沿うかを検査し、結果を JSON 1 行で標準出力へ出す。
 * 規則: closing keyword は Closes のみ許可（他の keyword は自 issue 宛でも禁止）。
 *       issue=N → `Closes #N` / `Refs #N` のどちらか一種のみ必須、かつ N 以外を指す closing keyword は禁止。
 *       issue=x → closing keyword を一切含まないこと（Refs は可）。
 *
 * 使い方: node --experimental-strip-types check-pr-body.ts --issue <n|x> <body-file>
 * 終了コード: 0 = 有効 / 1 = 無効 / 2 = 使い方の誤り（stderr にメッセージ、stdout は空）。
 */

import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export type CheckResult =
  | { valid: true; keyword: "Closes" | "Refs" | null }
  | { valid: false; errors: string[] };

const REFERENCE_PATTERN =
  /\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs):?[ \t]+#(\d+)\b/gi;

const ISSUE_PATTERN = /^(\d+|x)$/;

const invalid = (errors: string[]): CheckResult => ({ valid: false, errors });

/** PR 本文を検査する。純関数。issue は番号文字列または "x"。 */
export const checkPrBody = (body: string, issue: string): CheckResult => {
  const refs = [...body.matchAll(REFERENCE_PATTERN)].map((m) => ({
    word: m[1].toLowerCase(),
    num: m[2],
  }));
  const closing = refs.filter((r) => r.word !== "refs");

  if (issue === "x") {
    if (closing.length === 0) return { valid: true, keyword: null };
    return invalid([
      `issue なしの PR に closing keyword は使えません: ${closing.map((r) => `${r.word} #${r.num}`).join(", ")}`,
    ]);
  }

  const errors: string[] = [];
  for (const r of closing) {
    if (r.num !== issue) {
      errors.push(
        `他の issue を閉じる closing keyword が含まれています: ${r.word} #${r.num}`,
      );
    } else if (r.word !== "closes") {
      errors.push(
        `closing keyword は Closes に統一してください: ${r.word} #${r.num}`,
      );
    }
  }
  const hasCloses = refs.some((r) => r.word === "closes" && r.num === issue);
  const hasRefs = refs.some((r) => r.word === "refs" && r.num === issue);
  if (hasCloses && hasRefs) {
    errors.push(`Closes #${issue} と Refs #${issue} は併記できません`);
  } else if (!hasCloses && !hasRefs) {
    errors.push(`Closes #${issue} または Refs #${issue} が見つかりません`);
  }
  if (errors.length > 0) return invalid(errors);
  return { valid: true, keyword: hasCloses ? "Closes" : "Refs" };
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
    `check-pr-body: ${reason}\n使い方: check-pr-body.ts --issue <n|x> <body-file>\n`,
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
  if (issue === undefined) usageError("--issue は必須です");
  if (positional.length !== 1)
    usageError("本文ファイルを 1 つ指定してください");

  let body: string;
  try {
    body = readFileSync(positional[0], "utf8");
  } catch {
    return usageError(`ファイルを読み取れません: ${positional[0]}`);
  }

  const result = checkPrBody(body, issue as string);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.valid ? 0 : 1);
};

if (isDirectRun()) {
  main();
}
