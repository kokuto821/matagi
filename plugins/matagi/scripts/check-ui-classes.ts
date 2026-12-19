#!/usr/bin/env -S node --experimental-strip-types
/**
 * UI 実装ファイル（React / Tailwind / HTML 等）のクラス文字列を走査し、
 * ui-design ルール（styling-rule/space-and-radius.md）で禁止された角丸クラスを検出する。
 *
 * 使い方: node --experimental-strip-types check-ui-classes.ts [--] <file-or-dir...>
 * 対象解決:
 *   - ディレクトリ指定時: 配下を再帰走査し、UI ソース拡張子（.tsx/.jsx/.ts/.js/.html）のみ検査
 *     （node_modules・.git・dist・build・.next・coverage・__tests__・symlink・test/spec/stories ファイルは除外）。
 *   - ファイル直接指定時: 拡張子やテスト名フィルタを適用せず、指定ファイルをそのまま検査する。
 *   - Vue / Svelte の独自テンプレート式（例: :class="..."）は対象外。
 * 出力 (stdout, JSON 1行):
 *   { valid: boolean, filesChecked: number, violations: UiClassViolation[] }
 * 終了コード: 0 = 違反なし / 1 = 違反あり / 2 = 引数・I/O エラー（stderr のみ出力）
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { isDirectRun } from "./is-direct-run.ts";

export type UiClassViolation = {
  file: string;
  line: number;
  column: number;
  rule: "forbidden-radius-class";
  className: string;
  message: string;
};

type StringSegment = {
  raw: string;
  startLine: number;
  startColumn: number;
  inClassContext: boolean;
  isJsEscaped: boolean;
};

type CliIo = {
  writeStdout?: (text: string) => void;
  writeStderr?: (text: string) => void;
};

const CLI_ARGV_START_INDEX = 2;

const ALLOWED_RADIUS_SIZES = new Set(["none", "lg", "xl", "full"]);

// 修飾子を剥がしたベースクラスに対する線形時間パターン（ReDoS を防ぐため量指定子のネストを避ける）
const BASE_RADIUS_PATTERN =
  /^!?rounded(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|es|ee))?(?:-(none|xs|sm|md|lg|xl|full|\d+xl|\[[^\]]+\]|\(--[a-zA-Z0-9_-]+\)))?!?$/;

const VALID_MODIFIER_PREFIX_PATTERN = /^[a-zA-Z0-9_@/.>*&=[\]():-]+$/;

const BARE_ROUNDED_TOKEN = "rounded";

const BASE_TAILWIND_SIBLING_PATTERN =
  /^!?(?:(?:p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|w|h|min-w|max-w|min-h|max-h|gap|space-x|space-y|bg|text|border|ring|shadow|opacity|cursor|font|leading|tracking|transition|duration|items|justify|self|grid-cols|col-span|z)-|(?:flex|inline-flex|grid|block|inline-block|hidden|relative|absolute|fixed|sticky|border)$)/;

const splitTailwindModifiers = (
  token: string,
): { prefix: string; base: string } | null => {
  let bracketDepth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === ":" && bracketDepth === 0) {
      lastColon = i;
    }
  }
  if (lastColon === -1) {
    return { prefix: "", base: token };
  }
  const prefix = token.slice(0, lastColon + 1);
  if (!VALID_MODIFIER_PREFIX_PATTERN.test(prefix)) {
    return null;
  }
  return { prefix, base: token.slice(lastColon + 1) };
};

const CLASS_HELPER_NAMES = new Set([
  "cn",
  "clsx",
  "twMerge",
  "cva",
  "classNames",
]);

const CLASS_ATTR_NAMES = new Set(["className", "class"]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "of",
  "instanceof",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

const REGEX_PRECEDING_PUNCT = new Set([
  "(",
  "[",
  "{",
  ",",
  ";",
  ":",
  "=",
  "!",
  "&",
  "|",
  "?",
  "+",
  "-",
  "*",
  "%",
  "^",
  "~",
  "<",
  ">",
]);

const UI_EXTENSIONS = new Set([".tsx", ".jsx", ".ts", ".js", ".html"]);

const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "coverage",
  "__tests__",
]);

const EXCLUDED_FILE_PATTERN = /\.(?:test|spec|stories)\.[^.]+$/;
const IDENTIFIER_CHAR_PATTERN = /[a-zA-Z0-9_$]/;
const WHITESPACE_CHAR_PATTERN = /\s/;
const ESCAPED_WHITESPACE_CHARS = new Set(["n", "r", "t"]);

const compareCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const extractStringSegments = (source: string): StringSegment[] => {
  const segments: StringSegment[] = [];
  const length = source.length;
  let i = 0;
  let line = 1;
  let col = 1;

  // 直前トークンの記録（正規表現リテラル判定・class 属性 / クラスヘルパー判定用）
  let lastWord = "";
  let lastNonWsChar = "";
  let pendingClassAttr = false;
  let pendingClassValue = false;
  const bracketClassStack: boolean[] = [];

  const isInClassBracket = (): boolean =>
    bracketClassStack.length > 0 &&
    bracketClassStack[bracketClassStack.length - 1] === true;

  const advance = (): string => {
    const ch = source[i] ?? "";
    i += 1;
    if (ch === "\n") {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return ch;
  };

  const canStartRegex = (): boolean => {
    if (lastNonWsChar === "") {
      return true;
    }
    if (REGEX_PRECEDING_PUNCT.has(lastNonWsChar)) {
      return true;
    }
    if (lastWord.length > 0 && REGEX_PRECEDING_KEYWORDS.has(lastWord)) {
      return true;
    }
    return false;
  };

  const skipRegexLiteral = (): void => {
    advance(); // 開始 /
    let inCharClass = false;
    while (i < length) {
      const ch = source[i];
      if (ch === "\n" || ch === "\r") {
        // 正規表現リテラルは改行を跨げない
        break;
      }
      if (ch === "\\") {
        advance();
        if (i < length && source[i] !== "\n" && source[i] !== "\r") {
          advance();
        }
        continue;
      }
      if (ch === "[") {
        inCharClass = true;
        advance();
        continue;
      }
      if (ch === "]" && inCharClass) {
        inCharClass = false;
        advance();
        continue;
      }
      if (ch === "/" && !inCharClass) {
        advance();
        while (i < length && /[a-z]/i.test(source[i] ?? "")) {
          advance();
        }
        break;
      }
      advance();
    }
    lastWord = "";
    lastNonWsChar = "/";
  };

  const scanQuoted = (
    quote: "'" | '"',
    inClassContext: boolean,
    allowMultiline: boolean,
  ): void => {
    advance(); // 開始クォート
    const startLine = line;
    const startColumn = col;
    let raw = "";
    let closed = false;

    while (i < length) {
      const ch = source[i];
      if (ch === "\\" && !allowMultiline) {
        raw += advance();
        if (i < length) {
          raw += advance();
        }
        continue;
      }
      if (!allowMultiline && (ch === "\n" || ch === "\r")) {
        // JSX テキスト中のアポストロフィ等による未閉じ暴走を防ぐ
        break;
      }
      if (ch === quote) {
        advance();
        closed = true;
        break;
      }
      raw += advance();
    }

    if (closed) {
      segments.push({
        raw,
        startLine,
        startColumn,
        inClassContext,
        isJsEscaped: !allowMultiline,
      });
    }
    lastWord = "";
    lastNonWsChar = quote;
  };

  const scanTemplate = (inClassContext: boolean): void => {
    advance(); // 開始バッククォート
    let segLine = line;
    let segCol = col;
    let raw = "";

    const flush = (): void => {
      if (raw.length > 0) {
        segments.push({
          raw,
          startLine: segLine,
          startColumn: segCol,
          inClassContext,
          isJsEscaped: true,
        });
        raw = "";
      }
    };

    while (i < length) {
      const ch = source[i];
      if (ch === "\\") {
        raw += advance();
        if (i < length) {
          raw += advance();
        }
        continue;
      }
      if (ch === "`") {
        flush();
        advance();
        lastWord = "";
        lastNonWsChar = "`";
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        flush();
        advance(); // $
        advance(); // {
        scanTokensUntilClosingBrace(inClassContext);
        segLine = line;
        segCol = col;
        continue;
      }
      raw += advance();
    }
    flush();
    lastWord = "";
    lastNonWsChar = "`";
  };

  const scanTokensUntilClosingBrace = (
    inheritedClassContext: boolean,
  ): void => {
    let braceDepth = 1;
    bracketClassStack.push(inheritedClassContext);
    lastWord = "";
    lastNonWsChar = "{";

    while (i < length && braceDepth > 0) {
      const ch = source[i] ?? "";
      const next = source[i + 1] ?? "";

      if (ch === "/" && next === "/") {
        while (i < length && source[i] !== "\n") {
          advance();
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        advance();
        advance();
        while (i < length && !(source[i] === "*" && source[i + 1] === "/")) {
          advance();
        }
        if (i < length) {
          advance();
          advance();
        }
        continue;
      }
      if (ch === "/" && canStartRegex()) {
        skipRegexLiteral();
        continue;
      }
      if (ch === "'" || ch === '"') {
        const ctx = pendingClassValue || isInClassBracket();
        const allowMultiline = pendingClassValue && ch === '"';
        pendingClassValue = false;
        scanQuoted(ch, ctx, allowMultiline);
        continue;
      }
      if (ch === "`") {
        const ctx = pendingClassValue || isInClassBracket();
        pendingClassValue = false;
        scanTemplate(ctx);
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        bracketClassStack.push(pendingClassValue || isInClassBracket());
        pendingClassValue = false;
        lastWord = "";
        lastNonWsChar = "{";
        advance();
        continue;
      }
      if (ch === "}") {
        braceDepth -= 1;
        bracketClassStack.pop();
        lastWord = "";
        lastNonWsChar = "}";
        advance();
        continue;
      }
      if (ch === "(") {
        const entersHelper = CLASS_HELPER_NAMES.has(lastWord);
        bracketClassStack.push(entersHelper || isInClassBracket());
        pendingClassAttr = false;
        pendingClassValue = false;
        lastWord = "";
        lastNonWsChar = "(";
        advance();
        continue;
      }
      if (ch === ")") {
        bracketClassStack.pop();
        lastWord = "";
        lastNonWsChar = ")";
        advance();
        continue;
      }
      if (ch === "=" && pendingClassAttr) {
        pendingClassAttr = false;
        pendingClassValue = true;
        lastWord = "";
        lastNonWsChar = "=";
        advance();
        continue;
      }
      if (IDENTIFIER_CHAR_PATTERN.test(ch)) {
        let word = "";
        while (i < length && IDENTIFIER_CHAR_PATTERN.test(source[i] ?? "")) {
          word += advance();
        }
        lastWord = word;
        lastNonWsChar = word[word.length - 1] ?? "";
        pendingClassAttr = CLASS_ATTR_NAMES.has(word);
        pendingClassValue = false;
        continue;
      }
      if (WHITESPACE_CHAR_PATTERN.test(ch)) {
        advance();
        continue;
      }
      pendingClassAttr = false;
      pendingClassValue = false;
      lastWord = "";
      lastNonWsChar = ch;
      advance();
    }
  };

  while (i < length) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (ch === "/" && next === "/") {
      // URL（例: https://...）の // は行コメントと誤認しない
      const prev = i > 0 ? source[i - 1] : "";
      if (prev === ":") {
        advance();
        advance();
        lastWord = "";
        lastNonWsChar = "/";
        continue;
      }
      while (i < length && source[i] !== "\n") {
        advance();
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      advance();
      advance();
      while (i < length && !(source[i] === "*" && source[i + 1] === "/")) {
        advance();
      }
      if (i < length) {
        advance();
        advance();
      }
      continue;
    }
    if (source.startsWith("<!--", i)) {
      for (let k = 0; k < 4; k += 1) advance();
      while (i < length && !source.startsWith("-->", i)) {
        advance();
      }
      if (source.startsWith("-->", i)) {
        for (let k = 0; k < 3; k += 1) advance();
      }
      continue;
    }
    if (ch === "/" && canStartRegex()) {
      skipRegexLiteral();
      continue;
    }
    if (ch === "'" || ch === '"') {
      const ctx = pendingClassValue || isInClassBracket();
      const allowMultiline = pendingClassValue && ch === '"';
      pendingClassValue = false;
      scanQuoted(ch, ctx, allowMultiline);
      continue;
    }
    if (ch === "`") {
      const ctx = pendingClassValue || isInClassBracket();
      pendingClassValue = false;
      scanTemplate(ctx);
      continue;
    }
    if (ch === "{") {
      bracketClassStack.push(pendingClassValue || isInClassBracket());
      pendingClassValue = false;
      lastWord = "";
      lastNonWsChar = "{";
      advance();
      continue;
    }
    if (ch === "}") {
      if (bracketClassStack.length > 0) {
        bracketClassStack.pop();
      }
      lastWord = "";
      lastNonWsChar = "}";
      advance();
      continue;
    }
    if (ch === "(") {
      const entersHelper = CLASS_HELPER_NAMES.has(lastWord);
      bracketClassStack.push(entersHelper || isInClassBracket());
      pendingClassAttr = false;
      pendingClassValue = false;
      lastWord = "";
      lastNonWsChar = "(";
      advance();
      continue;
    }
    if (ch === ")") {
      if (bracketClassStack.length > 0) {
        bracketClassStack.pop();
      }
      lastWord = "";
      lastNonWsChar = ")";
      advance();
      continue;
    }
    if (ch === "=" && pendingClassAttr) {
      pendingClassAttr = false;
      pendingClassValue = true;
      lastWord = "";
      lastNonWsChar = "=";
      advance();
      continue;
    }
    if (IDENTIFIER_CHAR_PATTERN.test(ch)) {
      let word = "";
      while (i < length && IDENTIFIER_CHAR_PATTERN.test(source[i] ?? "")) {
        word += advance();
      }
      lastWord = word;
      lastNonWsChar = word[word.length - 1] ?? "";
      pendingClassAttr = CLASS_ATTR_NAMES.has(word);
      pendingClassValue = false;
      continue;
    }
    if (WHITESPACE_CHAR_PATTERN.test(ch)) {
      advance();
      continue;
    }
    pendingClassAttr = false;
    pendingClassValue = false;
    lastWord = "";
    lastNonWsChar = ch;
    advance();
  }

  return segments;
};

type TokenPosition = {
  token: string;
  line: number;
  column: number;
};

const tokenizeSegment = (segment: StringSegment): TokenPosition[] => {
  const tokens: TokenPosition[] = [];
  const text = segment.raw;
  let idx = 0;
  let currentLine = segment.startLine;
  let currentCol = segment.startColumn;

  const isBoundary = (pos: number): number => {
    const ch = text[pos];
    if (ch === undefined) {
      return 0;
    }
    if (WHITESPACE_CHAR_PATTERN.test(ch)) {
      return 1;
    }
    if (
      segment.isJsEscaped &&
      ch === "\\" &&
      ESCAPED_WHITESPACE_CHARS.has(text[pos + 1] ?? "")
    ) {
      return 2;
    }
    return 0;
  };

  while (idx < text.length) {
    const boundaryLen = isBoundary(idx);
    if (boundaryLen > 0) {
      for (let k = 0; k < boundaryLen; k += 1) {
        if (text[idx] === "\n") {
          currentLine += 1;
          currentCol = 1;
        } else {
          currentCol += 1;
        }
        idx += 1;
      }
      continue;
    }

    const tokenLine = currentLine;
    const tokenCol = currentCol;
    let token = "";
    while (idx < text.length && isBoundary(idx) === 0) {
      if (segment.isJsEscaped && text[idx] === "\\" && idx + 1 < text.length) {
        token += text[idx + 1];
        currentCol += 2;
        idx += 2;
        continue;
      }
      token += text[idx];
      currentCol += 1;
      idx += 1;
    }

    if (token.length > 0) {
      tokens.push({ token, line: tokenLine, column: tokenCol });
    }
  }

  return tokens;
};

const isTailwindSiblingToken = (token: string): boolean => {
  if (token === BARE_ROUNDED_TOKEN) {
    return false;
  }
  const split = splitTailwindModifiers(token);
  if (split === null) {
    return false;
  }
  return BASE_TAILWIND_SIBLING_PATTERN.test(split.base);
};

const isForbiddenRadiusToken = (
  token: string,
  hasTailwindContext: boolean,
): boolean => {
  const split = splitTailwindModifiers(token);
  if (split === null) {
    return false;
  }
  const match = BASE_RADIUS_PATTERN.exec(split.base);
  if (match === null) {
    return false;
  }
  const size = match[1];
  if (size !== undefined && ALLOWED_RADIUS_SIZES.has(size)) {
    return false;
  }
  if (token === BARE_ROUNDED_TOKEN && !hasTailwindContext) {
    return false;
  }
  return true;
};

export const checkUiClassesInSource = (
  source: string,
  filePath: string,
): UiClassViolation[] => {
  const violations: UiClassViolation[] = [];
  const segments = extractStringSegments(source);

  for (const segment of segments) {
    const positionedTokens = tokenizeSegment(segment);
    if (positionedTokens.length === 0) {
      continue;
    }
    const hasSiblingTailwind = positionedTokens.some(({ token }) =>
      isTailwindSiblingToken(token),
    );
    const tailwindContext = segment.inClassContext || hasSiblingTailwind;

    for (const { token, line, column } of positionedTokens) {
      if (isForbiddenRadiusToken(token, tailwindContext)) {
        violations.push({
          file: filePath,
          line,
          column,
          rule: "forbidden-radius-class",
          className: token,
          message: `禁止された角丸クラス "${token}" が使われています（許可: rounded-lg / rounded-xl / rounded-full / rounded-none）`,
        });
      }
    }
  }

  return violations;
};

const walkDirectory = (dirPath: string, results: string[]): void => {
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    compareCodePoint(a.name, b.name),
  );
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }
      walkDirectory(fullPath, results);
      continue;
    }
    if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (UI_EXTENSIONS.has(ext) && !EXCLUDED_FILE_PATTERN.test(entry.name)) {
        results.push(fullPath);
      }
    }
  }
};

export const collectTargetFiles = (targets: string[]): string[] => {
  const files: string[] = [];
  const seen = new Set<string>();

  for (const target of targets) {
    const st = statSync(target);
    if (st.isDirectory()) {
      const found: string[] = [];
      walkDirectory(target, found);
      for (const f of found) {
        const key = resolve(f);
        if (!seen.has(key)) {
          seen.add(key);
          files.push(f);
        }
      }
    } else if (st.isFile()) {
      const key = resolve(target);
      if (!seen.has(key)) {
        seen.add(key);
        files.push(target);
      }
    } else {
      throw new Error(`通常ファイルでもディレクトリでもありません: ${target}`);
    }
  }

  return files;
};

export const runCli = (args: string[], io: CliIo = {}): number => {
  const writeStdout =
    io.writeStdout ?? ((s: string) => process.stdout.write(s));
  const writeStderr =
    io.writeStderr ?? ((s: string) => process.stderr.write(s));

  const targets: string[] = [];
  let afterDoubleDash = false;

  for (const arg of args) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      writeStderr(`error: 未知のオプションです: ${arg}\n`);
      return 2;
    }
    targets.push(arg);
  }

  if (targets.length === 0) {
    writeStderr(
      "error: 検査対象のファイルまたはディレクトリを1つ以上指定してください\n",
    );
    return 2;
  }

  let files: string[];
  try {
    files = collectTargetFiles(targets);
  } catch (err) {
    writeStderr(
      `error: 対象パスを読み込めません: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 2;
  }

  const violations: UiClassViolation[] = [];
  for (const file of files) {
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch (err) {
      writeStderr(
        `error: ファイルを読み込めません (${file}): ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 2;
    }
    violations.push(...checkUiClassesInSource(source, file));
  }

  writeStdout(
    `${JSON.stringify({
      valid: violations.length === 0,
      filesChecked: files.length,
      violations,
    })}\n`,
  );
  return violations.length === 0 ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(CLI_ARGV_START_INDEX));
}
