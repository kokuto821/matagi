// Run: vitest run (plugins/matagi-kaji/ 配下)
//
// cli.ts の runCli / parsePlan のユニットテスト（注入した in-memory I/O を使う）。
// 記法の正: shared-rules/prompt-commonization/commonization-rule.md

import { posix } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CliIo } from "../cli.ts";
import { parsePlan, runCli } from "../cli.ts";
import {
  BODY_LINES,
  COMMON_PATH,
  END_LINE_TEXT,
  LONG_BASE,
  LONG_CLOSE,
  PHRASE_DIR,
  PHRASE_NAME,
  PLAN_FILE,
  SECOND_COMMON_PATH,
  SECOND_TARGET,
  SHARED_LINE,
  STATUS_ERROR,
  STATUS_FINDINGS,
  STATUS_OK,
  startLineTextOf,
  TARGET,
  TRAILING_NEWLINE,
  toText,
} from "./helpers.ts";

const CWD = "/work";
const ROOT = "/repo";
const RELATIVE_ROOT = "repo";
const THIRD_TARGET = "skills/c/SKILL.md";
const MISSING_PATH = "missing.md";
const OUT_FILE = "tmp/candidates.json";

const USAGE_PATTERN = /usage|使用法/i;

const PHRASE_CONTENT = toText(BODY_LINES) + TRAILING_NEWLINE;
const OLD_LINES = ["古い言い回し1。", "古い言い回し2。"];

// 1 行目 = 見出し、2 行目 = 開始行、末尾 1 行。ブロックの開始行は 2。
const BLOCK_START_LINE_NUMBER = 2;
function promptOf(bodyLines: string[], phrasePath = COMMON_PATH): string {
  return toText([
    "# 見出し",
    startLineTextOf(phrasePath),
    ...bodyLines,
    END_LINE_TEXT,
    "末尾",
  ]);
}
const SYNCED_PROMPT = promptOf(BODY_LINES);
const STALE_PROMPT = promptOf(["古い言い回し。"]);
// apply の対象（import ブロックを持たない元の文）。行 2-3 が OLD_LINES。
const PLAIN_PROMPT = toText(["# 見出し", ...OLD_LINES, "末尾"]);

// in-memory I/O。files のキーは絶対パス。パスは cwd 基準で解決する。
type Written = { path: string; content: string };

type FakeIo = {
  io: CliIo;
  files: Map<string, string>;
  writes: Written[];
  stdoutChunks: string[];
  stderrChunks: string[];
};

function absoluteOf(base: string, relativePath: string): string {
  return posix.join(base, relativePath);
}

function filesOf(
  base: string,
  entries: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).map(([path, content]) => [
      absoluteOf(base, path),
      content,
    ]),
  );
}

function isExcludedPath(relativePath: string): boolean {
  const segments = relativePath.split("/");
  return segments.includes("node_modules") || segments.includes(".git");
}

function createIo(initialFiles: Record<string, string>, cwd = CWD): FakeIo {
  const files = new Map(Object.entries(initialFiles));
  const writes: Written[] = [];
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const resolve = (path: string) => posix.resolve(cwd, path);

  const io: CliIo = {
    cwd,
    readFile: (path) => files.get(resolve(path)),
    writeFile: (path, content) => {
      files.set(resolve(path), content);
      writes.push({ path: resolve(path), content });
    },
    listMarkdownFiles: (path) => {
      const absolute = resolve(path);
      if (files.has(absolute)) {
        return [path];
      }
      const prefix = `${absolute}/`;
      const children = [...files.keys()]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length));
      if (children.length === 0) {
        return undefined;
      }
      return children
        .filter((child) => child.endsWith(".md") && !isExcludedPath(child))
        .sort()
        .map((child) => `${path.replace(/\/$/, "")}/${child}`);
    },
    stdout: (text) => {
      stdoutChunks.push(text);
    },
    stderr: (text) => {
      stderrChunks.push(text);
    },
  };
  return { io, files, writes, stdoutChunks, stderrChunks };
}

// 各呼び出しを 1 回分の出力として扱い、末尾に改行がなければ補って行に分ける。
function linesOf(chunks: string[]): string[] {
  return chunks
    .map((chunk) => (chunk.endsWith("\n") ? chunk : `${chunk}\n`))
    .join("")
    .split("\n")
    .filter((line) => line !== "");
}

function stdoutLinesOf(fake: FakeIo): string[] {
  return linesOf(fake.stdoutChunks);
}

function stderrLinesOf(fake: FakeIo): string[] {
  return linesOf(fake.stderrChunks);
}

function stdoutTextOf(fake: FakeIo): string {
  return stdoutLinesOf(fake).join("\n");
}

type RunResult = FakeIo & { status: number };

function runIn(
  argv: string[],
  initialFiles: Record<string, string>,
  cwd = CWD,
): RunResult {
  const fake = createIo(initialFiles, cwd);
  const status = runCli(argv, fake.io);
  return { ...fake, status };
}

function contentAt(fake: FakeIo, path: string): string | undefined {
  return fake.files.get(path);
}

// 計画 JSON の手書きビルダー。undefined を渡したフィールドは JSON から落ちる。
function occurrenceJson(overrides: Record<string, unknown> = {}) {
  return {
    file: TARGET,
    startLine: 2,
    endLine: 3,
    expectedText: OLD_LINES.join("\n"),
    ...overrides,
  };
}

function phraseJson(
  overrides: Record<string, unknown> = {},
  occurrences: unknown[] = [occurrenceJson()],
) {
  return {
    name: PHRASE_NAME,
    text: BODY_LINES.join("\n"),
    occurrences,
    ...overrides,
  };
}

function planJson(overrides: Record<string, unknown> = {}) {
  return { dir: PHRASE_DIR, phrases: [phraseJson()], ...overrides };
}

function planTextOf(plan: unknown): string {
  return JSON.stringify(plan);
}

// 2 ファイル（TARGET と SECOND_TARGET）の行 2-3 を共通文言へ置換する計画。
const TWO_FILE_PLAN_TEXT = planTextOf(
  planJson({
    phrases: [
      phraseJson({}, [
        occurrenceJson(),
        occurrenceJson({ file: SECOND_TARGET }),
      ]),
    ],
  }),
);

function errorsOf(result: ReturnType<typeof parsePlan>): string[] {
  return "errors" in result ? result.errors : [];
}

describe("終了コード", () => {
  test("check: 展開本文が共通文言と同期済みなら 0 で何も出力しない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(stdoutLinesOf(result)).toEqual([]);
  });

  test("check: 食い違いがあれば 1 で「file:line: メッセージ」を stdout に出す", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(`^${TARGET}:${BLOCK_START_LINE_NUMBER}: \\S`),
    );
  });

  test("check: 共通文言ファイルが無い import は 1 で報告し、メッセージにそのパスを含める", () => {
    // Arrange
    const files = filesOf(CWD, { [TARGET]: SYNCED_PROMPT });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`${TARGET}:${BLOCK_START_LINE_NUMBER}: `);
    expect(lines[0]).toContain(COMMON_PATH);
  });

  test("check: 存在しない path は 2 で stderr にエラーを出す", () => {
    // Act
    const result = runIn(["check", MISSING_PATH], {});

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(result).join("\n")).toContain(MISSING_PATH);
  });

  test("check: 存在しない path が混ざれば、他のファイルが同期済みでも 2", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, MISSING_PATH], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
  });

  test("check: import ブロックのないファイルは 0", () => {
    // Arrange
    const files = filesOf(CWD, { [TARGET]: PLAIN_PROMPT });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });

  test("check: 構文不正（@end 欠落）は 1 で、その行番号を報告する", () => {
    // Arrange
    const unclosed = toText(["# 見出し", startLineTextOf(COMMON_PATH), "本文"]);
    const files = filesOf(CWD, { [TARGET]: unclosed });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(`^${TARGET}:${BLOCK_START_LINE_NUMBER}: \\S`),
    );
  });

  test("check: 何も書き込まない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    expect(result.writes).toEqual([]);
  });

  test("expand: 成功は 0", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });

  test("detect: 成功は 0", () => {
    // Arrange
    const files = filesOf(CWD, { [TARGET]: PLAIN_PROMPT });

    // Act
    const result = runIn(["detect", TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });

  test("apply: 成功は 0", () => {
    // Arrange
    const files = filesOf(CWD, {
      [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
      [TARGET]: PLAIN_PROMPT,
      [SECOND_TARGET]: PLAIN_PROMPT,
    });

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });
});

describe("--root", () => {
  test("check: 共通文言ファイルのパスを root 相対で解決する（cwd 側に無くても同期済みと判定する）", () => {
    // Arrange
    const files = filesOf(ROOT, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, "--root", ROOT], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });

  test("check: root が cwd 相対のパスでも cwd 基準で解決する", () => {
    // Arrange
    const files = filesOf(absoluteOf(CWD, RELATIVE_ROOT), {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, "--root", RELATIVE_ROOT], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
  });

  test("check: root を指定したとき、cwd 側のファイルは読まない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, "--root", ROOT], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
  });

  test("check: root 指定時も出力のファイル名は root 相対", () => {
    // Arrange
    const files = filesOf(ROOT, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, "--root", ROOT], files);

    // Assert
    expect(stdoutLinesOf(result)[0]).toMatch(
      new RegExp(`^${TARGET}:${BLOCK_START_LINE_NUMBER}: `),
    );
  });

  test("expand: root 配下のファイルを更新する", () => {
    // Arrange
    const files = filesOf(ROOT, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET, "--root", ROOT], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(result.writes).toEqual([
      { path: absoluteOf(ROOT, TARGET), content: SYNCED_PROMPT },
    ]);
  });

  test("detect: occurrences の file を root 相対で出力する", () => {
    // Arrange
    const sharedParagraph = toText(["# 見出し", "", SHARED_LINE]);
    const files = filesOf(ROOT, {
      [TARGET]: sharedParagraph,
      [SECOND_TARGET]: sharedParagraph,
    });

    // Act
    const result = runIn(
      ["detect", TARGET, SECOND_TARGET, "--root", ROOT],
      files,
    );

    // Assert
    const output = JSON.parse(stdoutTextOf(result));
    expect(
      output.candidates[0].occurrences.map((o: { file: string }) => o.file),
    ).toEqual([TARGET, SECOND_TARGET]);
  });

  test("apply: 計画ファイルは cwd 基準、計画内の file と共通文言の置き場は root 相対で解決する", () => {
    // Arrange
    const files = {
      ...filesOf(CWD, { [PLAN_FILE]: TWO_FILE_PLAN_TEXT }),
      ...filesOf(ROOT, {
        [TARGET]: PLAIN_PROMPT,
        [SECOND_TARGET]: PLAIN_PROMPT,
      }),
    };

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE, "--root", ROOT], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(result.writes.map(({ path }) => path)).toEqual([
      absoluteOf(ROOT, COMMON_PATH),
      absoluteOf(ROOT, TARGET),
      absoluteOf(ROOT, SECOND_TARGET),
    ]);
  });

  test("apply: root 指定時も stdout のパスは root 相対", () => {
    // Arrange
    const files = {
      ...filesOf(CWD, { [PLAN_FILE]: TWO_FILE_PLAN_TEXT }),
      ...filesOf(ROOT, {
        [TARGET]: PLAIN_PROMPT,
        [SECOND_TARGET]: PLAIN_PROMPT,
      }),
    };

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE, "--root", ROOT], files);

    // Assert
    expect(stdoutLinesOf(result)).toEqual([COMMON_PATH, TARGET, SECOND_TARGET]);
  });
});

describe("使用法エラー", () => {
  test.each([
    ["サブコマンド省略", []],
    ["未知のサブコマンド", ["unknown"]],
    ["detect の paths なし", ["detect"]],
    ["detect の paths なし（オプションのみ）", ["detect", "--root", ROOT]],
    ["expand の paths なし", ["expand"]],
    ["check の paths なし", ["check"]],
    ["apply の --plan なし", ["apply"]],
    ["apply の --plan に値なし", ["apply", "--plan"]],
    ["check の未知オプション", ["check", TARGET, "--unknown"]],
    ["detect の未知オプション", ["detect", TARGET, "--bogus", "1"]],
    ["apply の未知オプション", ["apply", "--plan", PLAN_FILE, "--bogus"]],
    ["detect の不正な --threshold", ["detect", TARGET, "--threshold", "abc"]],
    ["detect の値なし --threshold", ["detect", TARGET, "--threshold"]],
    [
      "detect の下限未満の --threshold",
      ["detect", TARGET, "--threshold", "-0.1"],
    ],
    [
      "detect の上限超過の --threshold",
      ["detect", TARGET, "--threshold", "1.5"],
    ],
    ["detect の不正な --min-chars", ["detect", TARGET, "--min-chars", "abc"]],
    ["detect の負の --min-chars", ["detect", TARGET, "--min-chars", "-1"]],
    ["detect の小数の --min-chars", ["detect", TARGET, "--min-chars", "1.5"]],
    ["detect の --out に値なし", ["detect", TARGET, "--out"]],
    ["detect の --out が空文字", ["detect", TARGET, "--out", ""]],
    ["detect の --out なしの --limit", ["detect", TARGET, "--limit", "5"]],
    [
      "detect の不正な --limit",
      ["detect", TARGET, "--out", OUT_FILE, "--limit", "abc"],
    ],
    [
      "detect の負の --limit",
      ["detect", TARGET, "--out", OUT_FILE, "--limit", "-1"],
    ],
    [
      "detect の小数の --limit",
      ["detect", TARGET, "--out", OUT_FILE, "--limit", "1.5"],
    ],
    [
      "detect の空の --limit",
      ["detect", TARGET, "--out", OUT_FILE, "--limit", ""],
    ],
    [
      "detect の値なし --limit",
      ["detect", TARGET, "--out", OUT_FILE, "--limit"],
    ],
    ["check の --out", ["check", TARGET, "--out", OUT_FILE]],
    ["apply に位置引数", ["apply", "--plan", PLAN_FILE, TARGET]],
    ["check の --root に値なし", ["check", TARGET, "--root"]],
  ])("%s は 2 で使用法を stderr に出す", (_label, argv) => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: PLAIN_PROMPT,
      [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
    });

    // Act
    const result = runIn(argv, files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(result).join("\n")).toMatch(USAGE_PATTERN);
    expect(stdoutLinesOf(result)).toEqual([]);
    expect(result.writes).toEqual([]);
  });
});

describe("detect", () => {
  const SHARED_FILE_TEXT = toText([
    "# 見出し",
    "",
    SHARED_LINE,
    "",
    "固有の文。",
  ]);
  const SECOND_FILE_TEXT = toText([
    "# 別の見出し",
    "",
    "前置き。",
    "",
    SHARED_LINE,
  ]);

  test("candidates を JSON で stdout に出力する（kind・unit・occurrences の file は root 相対）", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SHARED_FILE_TEXT,
      [SECOND_TARGET]: SECOND_FILE_TEXT,
    });

    // Act
    const result = runIn(["detect", TARGET, SECOND_TARGET], files);

    // Assert
    expect(JSON.parse(stdoutTextOf(result))).toEqual({
      candidates: [
        {
          id: "c1",
          kind: "exact",
          unit: "paragraph",
          similarity: 1,
          occurrences: [
            { file: TARGET, startLine: 3, endLine: 3, text: SHARED_LINE },
            {
              file: SECOND_TARGET,
              startLine: 5,
              endLine: 5,
              text: SHARED_LINE,
            },
          ],
        },
      ],
    });
  });

  test("候補がなければ空配列の candidates を出力する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SHARED_FILE_TEXT,
      [SECOND_TARGET]: toText(["# 別の見出し", "", "全く別の内容の文章です。"]),
    });

    // Act
    const result = runIn(["detect", TARGET, SECOND_TARGET], files);

    // Assert
    expect(JSON.parse(stdoutTextOf(result))).toEqual({ candidates: [] });
  });

  test("何も書き込まない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SHARED_FILE_TEXT,
      [SECOND_TARGET]: SECOND_FILE_TEXT,
    });

    // Act
    const result = runIn(["detect", TARGET, SECOND_TARGET], files);

    // Assert
    expect(result.writes).toEqual([]);
  });

  test("ディレクトリを渡すと配下の md を再帰的に集めて候補にする", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SHARED_FILE_TEXT,
      [THIRD_TARGET]: SECOND_FILE_TEXT,
      "skills/a/notes.txt": SHARED_LINE,
    });

    // Act
    const result = runIn(["detect", "skills"], files);

    // Assert
    const output = JSON.parse(stdoutTextOf(result));
    expect(
      output.candidates[0].occurrences.map((o: { file: string }) => o.file),
    ).toEqual([TARGET, THIRD_TARGET]);
  });

  // 20 文字・末尾 1 文字違い（bigram の Jaccard = 18/20 = 0.9）。
  const NEAR_FILES = filesOf(CWD, {
    [TARGET]: LONG_BASE,
    [SECOND_TARGET]: LONG_CLOSE,
  });

  test("--threshold 以上の類似度なら near 候補になる", () => {
    // Act
    const result = runIn(
      [
        "detect",
        TARGET,
        SECOND_TARGET,
        "--threshold",
        "0.85",
        "--min-chars",
        "5",
      ],
      NEAR_FILES,
    );

    // Assert
    const output = JSON.parse(stdoutTextOf(result));
    expect(output.candidates).toHaveLength(1);
    expect(output.candidates[0].kind).toBe("near");
    expect(output.candidates[0].similarity).toBeCloseTo(0.9, 10);
  });

  test("--threshold を類似度より高くすると候補にならない", () => {
    // Act
    const result = runIn(
      [
        "detect",
        TARGET,
        SECOND_TARGET,
        "--threshold",
        "0.95",
        "--min-chars",
        "5",
      ],
      NEAR_FILES,
    );

    // Assert
    expect(JSON.parse(stdoutTextOf(result))).toEqual({ candidates: [] });
  });

  test("--min-chars 以上の長さなら候補になる", () => {
    // Act
    const result = runIn(
      [
        "detect",
        TARGET,
        SECOND_TARGET,
        "--threshold",
        "0.85",
        "--min-chars",
        "20",
      ],
      NEAR_FILES,
    );

    // Assert
    expect(JSON.parse(stdoutTextOf(result)).candidates).toHaveLength(1);
  });

  test("--min-chars より短い文は候補にならない", () => {
    // Act
    const result = runIn(
      [
        "detect",
        TARGET,
        SECOND_TARGET,
        "--threshold",
        "0.85",
        "--min-chars",
        "21",
      ],
      NEAR_FILES,
    );

    // Assert
    expect(JSON.parse(stdoutTextOf(result))).toEqual({ candidates: [] });
  });
});

describe("detect --out / --limit", () => {
  // 互いに共通の bigram を持たない 3 つの段落（既定の最小文字数 20 を超える）。
  const PARAGRAPHS = [
    SHARED_LINE,
    "あいうえおかきくけこさしすせそたちつてと。",
    "abcdefghijklmnopqrstuvwxyz0123456789",
  ];
  const DEFAULT_OUT_LIMIT_FILES = filesOf(CWD, {
    [TARGET]: toText(PARAGRAPHS.flatMap((line) => [line, ""])),
    [SECOND_TARGET]: toText(PARAGRAPHS.flatMap((line) => [line, ""])),
  });
  const OUT_PATH = absoluteOf(CWD, OUT_FILE);
  const DETECT_ARGS = ["detect", TARGET, SECOND_TARGET];

  function summaryOf(result: RunResult) {
    return JSON.parse(stdoutTextOf(result));
  }

  test("--out なしは従来どおり全量を indent 2 で stdout に出す（要約にならない）", () => {
    // Act
    const result = runIn(DETECT_ARGS, DEFAULT_OUT_LIMIT_FILES);

    // Assert
    const text = result.stdoutChunks.join("");
    const parsed = JSON.parse(text);
    expect(Object.keys(parsed)).toEqual(["candidates"]);
    expect(parsed.candidates).toHaveLength(PARAGRAPHS.length);
    expect(text).toBe(`${JSON.stringify(parsed, null, 2)}\n`);
    expect(result.writes).toEqual([]);
  });

  test("--out: 全量 JSON（従来の stdout と同一内容）を cwd 基準のファイルへ書く", () => {
    // Arrange
    const plain = runIn(DETECT_ARGS, DEFAULT_OUT_LIMIT_FILES);

    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(result.writes.map(({ path }) => path)).toEqual([OUT_PATH]);
    expect(contentAt(result, OUT_PATH)).toBe(plain.stdoutChunks.join(""));
  });

  test("--out の相対パスは --root ではなく cwd 基準で解決する", () => {
    // Arrange
    const files = filesOf(ROOT, {
      [TARGET]: toText(PARAGRAPHS.flatMap((line) => [line, ""])),
      [SECOND_TARGET]: toText(PARAGRAPHS.flatMap((line) => [line, ""])),
    });

    // Act
    const result = runIn(
      [...DETECT_ARGS, "--root", ROOT, "--out", OUT_FILE],
      files,
    );

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(result.writes.map(({ path }) => path)).toEqual([OUT_PATH]);
  });

  test("--out: stdout は改行を含まない 1 行の JSON 要約（末尾の改行のみ）", () => {
    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    const text = result.stdoutChunks.join("");
    expect(text.endsWith("\n")).toBe(true);
    expect(text.slice(0, -1)).not.toContain("\n");
    expect(Object.keys(JSON.parse(text))).toEqual([
      "total",
      "shown",
      "truncated",
      "outFile",
      "candidates",
    ]);
  });

  test("--out: 要約は全量 JSON の先頭から limit 件（既定 30）を載せる", () => {
    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    const summary = summaryOf(result);
    const full = JSON.parse(contentAt(result, OUT_PATH) ?? "");
    expect(summary.total).toBe(PARAGRAPHS.length);
    expect(summary.shown).toBe(PARAGRAPHS.length);
    expect(summary.truncated).toBe(false);
    expect(summary.outFile).toBe(OUT_FILE);
    expect(
      summary.candidates.map((candidate: { id: string }) => candidate.id),
    ).toEqual(full.candidates.map((candidate: { id: string }) => candidate.id));
    expect(summary.candidates[0].locations).toEqual([
      `${TARGET}:1-1`,
      `${SECOND_TARGET}:1-1`,
    ]);
    expect(summary.candidates[0].occurrenceCount).toBe(2);
    expect(summary.candidates[0].preview).toBe(SHARED_LINE);
  });

  test("--limit: 件数を絞り truncated が true になる（ファイルは全量のまま）", () => {
    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE, "--limit", "2"],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    const summary = summaryOf(result);
    expect(summary.total).toBe(PARAGRAPHS.length);
    expect(summary.shown).toBe(2);
    expect(summary.truncated).toBe(true);
    expect(summary.candidates).toHaveLength(2);
    expect(
      JSON.parse(contentAt(result, OUT_PATH) ?? "").candidates,
    ).toHaveLength(PARAGRAPHS.length);
  });

  test("--limit が候補数と等しければ truncated は false", () => {
    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE, "--limit", `${PARAGRAPHS.length}`],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    expect(summaryOf(result).truncated).toBe(false);
  });

  test("--limit 0: 候補を載せず truncated は true", () => {
    // Act
    const result = runIn(
      [...DETECT_ARGS, "--out", OUT_FILE, "--limit", "0"],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(summaryOf(result)).toMatchObject({
      total: PARAGRAPHS.length,
      shown: 0,
      truncated: true,
      candidates: [],
    });
  });

  test("候補が 0 件でも --out は空の candidates を書き、要約は truncated false", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SHARED_LINE,
      [SECOND_TARGET]: "全く別の内容の文章です。",
    });

    // Act
    const result = runIn([...DETECT_ARGS, "--out", OUT_FILE], files);

    // Assert
    expect(summaryOf(result)).toEqual({
      total: 0,
      shown: 0,
      truncated: false,
      outFile: OUT_FILE,
      candidates: [],
    });
    expect(JSON.parse(contentAt(result, OUT_PATH) ?? "")).toEqual({
      candidates: [],
    });
  });

  test("--out の書き込みに失敗したら 2 で理由を stderr に出し、stdout は空", () => {
    // Arrange
    const fake = createIo(DEFAULT_OUT_LIMIT_FILES);
    fake.io.writeFile = () => {
      throw new Error("disk full");
    };

    // Act
    const status = runCli([...DETECT_ARGS, "--out", OUT_FILE], fake.io);

    // Assert
    expect(status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(fake).join("\n")).toContain("disk full");
    expect(stdoutLinesOf(fake)).toEqual([]);
  });

  test("入力エラー（存在しない path）では --out を書かない", () => {
    // Act
    const result = runIn(
      ["detect", MISSING_PATH, "--out", OUT_FILE],
      DEFAULT_OUT_LIMIT_FILES,
    );

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
  });
});

describe("apply", () => {
  const TWO_FILES = filesOf(CWD, {
    [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
    [TARGET]: PLAIN_PROMPT,
    [SECOND_TARGET]: PLAIN_PROMPT,
  });

  test("共通文言ファイルと対象ファイルを計画どおりの内容で書き込む", () => {
    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], TWO_FILES);

    // Assert
    expect(result.writes).toEqual([
      { path: absoluteOf(CWD, COMMON_PATH), content: PHRASE_CONTENT },
      { path: absoluteOf(CWD, TARGET), content: SYNCED_PROMPT },
      { path: absoluteOf(CWD, SECOND_TARGET), content: SYNCED_PROMPT },
    ]);
  });

  test("書いたパスを 1 行ずつ stdout に出す", () => {
    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], TWO_FILES);

    // Assert
    expect(stdoutLinesOf(result)).toEqual([COMMON_PATH, TARGET, SECOND_TARGET]);
  });

  test("適用後のファイルは check で同期済みになる", () => {
    // Arrange
    const applied = runIn(["apply", "--plan", PLAN_FILE], TWO_FILES);

    // Act
    const checkResult = runCli(["check", TARGET, SECOND_TARGET], applied.io);

    // Assert
    expect(checkResult).toBe(STATUS_OK);
  });

  test.each([
    [
      "stale-plan",
      "計画作成後に対象ファイルが変わっている",
      filesOf(CWD, {
        [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
        [TARGET]: toText([
          "# 見出し",
          "変更された行",
          OLD_LINES[1] ?? "",
          "末尾",
        ]),
        [SECOND_TARGET]: PLAIN_PROMPT,
      }),
    ],
    [
      "missing-file",
      "対象ファイルが読めない",
      filesOf(CWD, { [PLAN_FILE]: TWO_FILE_PLAN_TEXT, [TARGET]: PLAIN_PROMPT }),
    ],
    [
      "phrase-conflict",
      "共通文言ファイルが別の内容で既に存在する",
      filesOf(CWD, {
        [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
        [TARGET]: PLAIN_PROMPT,
        [SECOND_TARGET]: PLAIN_PROMPT,
        [COMMON_PATH]: "別の内容\n",
      }),
    ],
  ])(
    "%s（%s）→ 何も書かず 2 で「error: <kind>: <message>」を stderr に出す",
    (kind, _label, files) => {
      // Act
      const result = runIn(["apply", "--plan", PLAN_FILE], files);

      // Assert
      const lines = stderrLinesOf(result);
      expect(result.status).toBe(STATUS_ERROR);
      expect(result.writes).toEqual([]);
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toMatch(new RegExp(`^error: ${kind}: \\S`));
      }
    },
  );

  test("不整合が複数あれば 1 件 1 行で全て stderr に出す", () => {
    // Arrange
    const changed = toText([
      "# 見出し",
      "変更された行",
      OLD_LINES[1] ?? "",
      "末尾",
    ]);
    const files = filesOf(CWD, {
      [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
      [TARGET]: changed,
      [SECOND_TARGET]: changed,
    });

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], files);

    // Assert
    const lines = stderrLinesOf(result);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(TARGET);
    expect(lines[1]).toContain(SECOND_TARGET);
  });

  test("一部のファイルだけ不整合でも、整合しているファイルを含め何も書かない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
      [TARGET]: PLAIN_PROMPT,
      [SECOND_TARGET]: toText(["# 見出し", "変更された行", "末尾"]),
    });

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(contentAt(result, absoluteOf(CWD, TARGET))).toBe(PLAIN_PROMPT);
  });

  test.each([
    ["不正な JSON", "{ not json"],
    [
      "形の違う計画（phrases が文字列）",
      planTextOf(planJson({ phrases: "x" })),
    ],
  ])("計画 JSON が不正（%s）なら何も書かず 2", (_label, planText) => {
    // Arrange
    const files = filesOf(CWD, {
      [PLAN_FILE]: planText,
      [TARGET]: PLAIN_PROMPT,
    });

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(stderrLinesOf(result).length).toBeGreaterThan(0);
  });

  test("計画ファイルが存在しなければ何も書かず 2 で stderr にエラーを出す", () => {
    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], {});

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(stderrLinesOf(result).join("\n")).toContain(PLAN_FILE);
  });
});

describe("expand", () => {
  test("食い違う展開本文を共通文言の最新で書き換える", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET], files);

    // Assert
    expect(result.writes).toEqual([
      { path: absoluteOf(CWD, TARGET), content: SYNCED_PROMPT },
    ]);
  });

  test("冪等: 2 回目の実行では書き込まない", () => {
    // Arrange
    const first = runIn(["expand", TARGET], {
      ...filesOf(CWD, {
        [TARGET]: STALE_PROMPT,
        [COMMON_PATH]: PHRASE_CONTENT,
      }),
    });
    const writesAfterFirst = first.writes.length;

    // Act
    const status = runCli(["expand", TARGET], first.io);

    // Assert
    expect(status).toBe(STATUS_OK);
    expect(first.writes).toHaveLength(writesAfterFirst);
  });

  test("すでに同期済みのファイルは書き込まない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_OK);
    expect(result.writes).toEqual([]);
  });

  test("複数ファイルのうち本文が変わるものだけ書き込む", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [SECOND_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET, SECOND_TARGET], files);

    // Assert
    expect(result.writes).toEqual([
      { path: absoluteOf(CWD, SECOND_TARGET), content: SYNCED_PROMPT },
    ]);
  });

  test("ディレクトリを渡すと配下の md をまとめて更新する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [THIRD_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", "skills"], files);

    // Assert
    expect(result.writes.map(({ path }) => path)).toEqual([
      absoluteOf(CWD, TARGET),
      absoluteOf(CWD, THIRD_TARGET),
    ]);
  });

  test("共通文言ファイルが欠落していれば何も書かず 2 で「file:line: メッセージ」を stderr に出す", () => {
    // Arrange
    const files = filesOf(CWD, { [TARGET]: STALE_PROMPT });

    // Act
    const result = runIn(["expand", TARGET], files);

    // Assert
    const lines = stderrLinesOf(result);
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      new RegExp(`^${TARGET}:${BLOCK_START_LINE_NUMBER}: \\S`),
    );
    expect(lines[0]).toContain(COMMON_PATH);
  });

  test("構文不正（@end 欠落）なら何も書かず 2 でその行を stderr に出す", () => {
    // Arrange
    const unclosed = toText(["# 見出し", startLineTextOf(COMMON_PATH), "本文"]);
    const files = filesOf(CWD, {
      [TARGET]: unclosed,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET], files);

    // Assert
    const lines = stderrLinesOf(result);
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(lines[0]).toMatch(
      new RegExp(`^${TARGET}:${BLOCK_START_LINE_NUMBER}: \\S`),
    );
  });

  test("複数ファイルのうち 1 つでもエラーなら、更新できるファイルも書かない", () => {
    // Arrange
    const missingPhrasePrompt = promptOf(
      ["古い言い回し。"],
      SECOND_COMMON_PATH,
    );
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [SECOND_TARGET]: missingPhrasePrompt,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET, SECOND_TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(stderrLinesOf(result).join("\n")).toContain(SECOND_TARGET);
  });
});

describe("check（共通文言ファイルと複数ファイル）", () => {
  const PHRASE_WITH_IMPORT = toText([
    BODY_LINES[0] ?? "",
    startLineTextOf(SECOND_COMMON_PATH),
    BODY_LINES[1] ?? "",
  ]);
  const PHRASE_IMPORT_LINE_NUMBER = 2;

  test("共通文言ファイルへの import 混入を、共通文言ファイル名で報告する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_WITH_IMPORT,
    });

    // Act
    const result = runIn(["check", TARGET], files);

    // Assert
    const phraseLines = stdoutLinesOf(result).filter((line) =>
      line.startsWith(`${COMMON_PATH}:`),
    );
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(phraseLines).toHaveLength(1);
    expect(phraseLines[0]).toMatch(
      new RegExp(`^${COMMON_PATH}:${PHRASE_IMPORT_LINE_NUMBER}: \\S`),
    );
  });

  test("同じ共通文言ファイルを複数のプロンプトが参照しても 1 回だけ検査する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [SECOND_TARGET]: SYNCED_PROMPT,
      [COMMON_PATH]: PHRASE_WITH_IMPORT,
    });

    // Act
    const result = runIn(["check", TARGET, SECOND_TARGET], files);

    // Assert
    const phraseLines = stdoutLinesOf(result).filter((line) =>
      line.startsWith(`${COMMON_PATH}:`),
    );
    expect(phraseLines).toHaveLength(1);
  });

  test("複数ファイルのうち食い違うものだけを paths の順に報告する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [SECOND_TARGET]: SYNCED_PROMPT,
      [THIRD_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", TARGET, SECOND_TARGET, THIRD_TARGET], files);

    // Assert
    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(new RegExp(`^${TARGET}:`));
    expect(lines[1]).toMatch(new RegExp(`^${THIRD_TARGET}:`));
  });

  test("ディレクトリを渡すと配下の md を再帰的に検査する", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: SYNCED_PROMPT,
      [THIRD_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["check", "skills"], files);

    // Assert
    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^${THIRD_TARGET}:`));
  });

  const TEMPLATE_SKILL = "plugins/matagi-kaji/template/skills/SKILL.md";
  const TEMPLATE_AGENT = "plugins/matagi-kaji/template/agents/AGENT.md";
  const TRANSITION_SOURCE =
    "plugins/matagi-kaji/prompt-commons/transition-note.md";
  const LEGEND_SOURCE =
    "plugins/matagi-kaji/prompt-commons/legend-user-and-delegation.md";
  const TRANSITION_LINE = "遷移は図に従い、判定基準・詳細は下の本文に従う。";
  const LEGEND_LINE =
    "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲";

  test("テンプレートの固定文が共通文言ファイルと一致していれば終了コード 0 を返す", () => {
    const files = filesOf(CWD, {
      [TEMPLATE_SKILL]: toText([TRANSITION_LINE, "", LEGEND_LINE]),
      [TEMPLATE_AGENT]: toText([TRANSITION_LINE]),
      [TRANSITION_SOURCE]: toText([TRANSITION_LINE]),
      [LEGEND_SOURCE]: toText([LEGEND_LINE]),
    });

    const result = runIn(["check", "plugins/matagi-kaji/template"], files);

    expect(result.status).toBe(STATUS_OK);
    expect(stdoutLinesOf(result)).toStrictEqual([]);
  });

  test("テンプレートの固定文が食い違う場合はテンプレートと共通文言ファイルの両方を含む指摘を返す", () => {
    const files = filesOf(CWD, {
      [TEMPLATE_SKILL]: toText(["書き換えた文", "", LEGEND_LINE]),
      [TRANSITION_SOURCE]: toText([TRANSITION_LINE]),
      [LEGEND_SOURCE]: toText([LEGEND_LINE]),
    });

    const result = runIn(["check", TEMPLATE_SKILL], files);

    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(TEMPLATE_SKILL);
    expect(lines[0]).toContain(TRANSITION_SOURCE);
  });

  test("テンプレートが参照する共通文言ファイルが欠落している場合は両方のパスを含む指摘を返す", () => {
    const files = filesOf(CWD, {
      [TEMPLATE_AGENT]: toText([TRANSITION_LINE]),
    });

    const result = runIn(["check", TEMPLATE_AGENT], files);

    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(TEMPLATE_AGENT);
    expect(lines[0]).toContain(TRANSITION_SOURCE);
  });

  test("テンプレートが参照する共通文言ファイルに frontmatter や @import がある場合は checkPhraseFile の指摘を返す", () => {
    const files = filesOf(CWD, {
      [TEMPLATE_AGENT]: toText([TRANSITION_LINE]),
      [TRANSITION_SOURCE]: toText([
        "---",
        "title: bad",
        "---",
        TRANSITION_LINE,
      ]),
    });

    const result = runIn(["check", TEMPLATE_AGENT], files);

    const lines = stdoutLinesOf(result);
    expect(result.status).toBe(STATUS_FINDINGS);
    expect(
      lines.filter((line) => line.startsWith(`${TRANSITION_SOURCE}:`)),
    ).toHaveLength(1);
  });
});

describe("parsePlan", () => {
  test("正しい形の JSON は plan として返す", () => {
    // Arrange
    const text = planTextOf(
      planJson({
        phrases: [
          phraseJson({}, [
            occurrenceJson(),
            occurrenceJson({ file: SECOND_TARGET, startLine: 5, endLine: 5 }),
          ]),
        ],
      }),
    );

    // Act
    const result = parsePlan(text);

    // Assert
    expect(result).toEqual({
      plan: {
        dir: PHRASE_DIR,
        phrases: [
          {
            name: PHRASE_NAME,
            text: BODY_LINES.join("\n"),
            occurrences: [
              {
                file: TARGET,
                startLine: 2,
                endLine: 3,
                expectedText: OLD_LINES.join("\n"),
              },
              {
                file: SECOND_TARGET,
                startLine: 5,
                endLine: 5,
                expectedText: OLD_LINES.join("\n"),
              },
            ],
          },
        ],
      },
    });
  });

  test.each([
    ["不正な JSON", "{ not json"],
    ["空文字列", ""],
    ["配列", "[]"],
    ["null", "null"],
    ["数値", "42"],
    ["文字列", '"text"'],
  ])(
    "トップレベルが計画オブジェクトでない（%s）なら errors を返す",
    (_label, text) => {
      // Act
      const result = parsePlan(text);

      // Assert
      expect(result).not.toHaveProperty("plan");
      expect(errorsOf(result).length).toBeGreaterThan(0);
    },
  );

  test.each([
    ["dir の欠落", planJson({ dir: undefined }), "dir"],
    ["dir の型違い", planJson({ dir: 1 }), "dir"],
    ["phrases の型違い", planJson({ phrases: "x" }), "phrases"],
    ["phrases 要素の型違い", planJson({ phrases: [1] }), "phrases[0]"],
    [
      "name の欠落",
      planJson({ phrases: [phraseJson({ name: undefined })] }),
      "phrases[0].name",
    ],
    [
      "text の型違い",
      planJson({ phrases: [phraseJson({ text: 1 })] }),
      "phrases[0].text",
    ],
    [
      "occurrences の欠落",
      planJson({ phrases: [phraseJson({ occurrences: undefined })] }),
      "phrases[0].occurrences",
    ],
    [
      "occurrences 要素の型違い",
      planJson({ phrases: [phraseJson({}, ["x"])] }),
      "phrases[0].occurrences[0]",
    ],
    [
      "file の欠落",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ file: undefined })])],
      }),
      "phrases[0].occurrences[0].file",
    ],
    [
      "startLine の欠落",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ startLine: undefined })])],
      }),
      "phrases[0].occurrences[0].startLine",
    ],
    [
      "startLine が非整数",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ startLine: 1.5 })])],
      }),
      "phrases[0].occurrences[0].startLine",
    ],
    [
      "startLine が文字列",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ startLine: "1" })])],
      }),
      "phrases[0].occurrences[0].startLine",
    ],
    [
      "endLine が非整数",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ endLine: 2.5 })])],
      }),
      "phrases[0].occurrences[0].endLine",
    ],
    [
      "expectedText の型違い",
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ expectedText: 1 })])],
      }),
      "phrases[0].occurrences[0].expectedText",
    ],
    [
      "2 件目の phrase の 2 件目の occurrence の不正",
      planJson({
        phrases: [
          phraseJson(),
          phraseJson({ name: "output-format" }, [
            occurrenceJson(),
            occurrenceJson({ startLine: 0.5 }),
          ]),
        ],
      }),
      "phrases[1].occurrences[1].startLine",
    ],
  ])(
    "形の違反（%s）は該当箇所のパスを含む errors を返す",
    (_label, plan, path) => {
      // Act
      const result = parsePlan(planTextOf(plan));

      // Assert
      expect(result).not.toHaveProperty("plan");
      expect(errorsOf(result).join("\n")).toContain(path);
    },
  );

  test("複数の違反は全て errors に含める", () => {
    // Arrange
    const text = planTextOf(
      planJson({ dir: 1, phrases: [phraseJson({ name: undefined })] }),
    );

    // Act
    const errors = errorsOf(parsePlan(text));

    // Assert
    expect(errors.some((error) => error.includes("dir"))).toBe(true);
    expect(errors.some((error) => error.includes("phrases[0].name"))).toBe(
      true,
    );
  });
});

describe("import の副作用", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([
    ["cli.ts", () => import("../cli.ts")],
    ["prompt-commons.ts", () => import("../prompt-commons.ts")],
  ])("%s を import しただけでは出力も終了も行わない", async (_name, load) => {
    // Arrange
    vi.resetModules();
    const stdoutSpy = vi.spyOn(process.stdout, "write");
    const stderrSpy = vi.spyOn(process.stderr, "write");
    const logSpy = vi.spyOn(console, "log");
    const errorSpy = vi.spyOn(console, "error");
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`process.exit(${code}) が呼ばれた`);
    });
    const exitCodeBefore = process.exitCode;

    // Act
    await load();

    // Assert
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(exitCodeBefore);
  });
});

describe("--threshold の範囲", () => {
  test.each(["0", "0.5", "1"])(
    "--threshold %s は範囲内として受理し 0 で終わる",
    (value) => {
      // Arrange
      const files = filesOf(CWD, { [TARGET]: PLAIN_PROMPT });

      // Act
      const result = runIn(["detect", TARGET, "--threshold", value], files);

      // Assert
      expect(result.status).toBe(STATUS_OK);
    },
  );
});

describe("書き込み途中の失敗", () => {
  const WRITE_FAILURE_REASON = "disk full";
  const SECOND_CALL = 2;

  // callNumber 回目の writeFile で例外を投げる fake I/O で runCli を実行する。
  function runWithFailingWrite(
    argv: string[],
    initialFiles: Record<string, string>,
    callNumber: number,
  ): RunResult {
    const fake = createIo(initialFiles);
    const originalWrite = fake.io.writeFile;
    let calls = 0;
    fake.io.writeFile = (path, content) => {
      calls += 1;
      if (calls === callNumber) {
        throw new Error(WRITE_FAILURE_REASON);
      }
      originalWrite(path, content);
    };
    const status = runCli(argv, fake.io);
    return { ...fake, status };
  }

  test("apply の 2 件目の書き込みが失敗したら、失敗したパスと理由・書き込み済みのパスを stderr に出して 2 で終わる", () => {
    // Arrange
    const files = filesOf(CWD, {
      [PLAN_FILE]: TWO_FILE_PLAN_TEXT,
      [TARGET]: PLAIN_PROMPT,
      [SECOND_TARGET]: PLAIN_PROMPT,
    });

    // Act
    const result = runWithFailingWrite(
      ["apply", "--plan", PLAN_FILE],
      files,
      SECOND_CALL,
    );

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(result)).toEqual([
      `error: 書き込みに失敗しました: ${TARGET}: ${WRITE_FAILURE_REASON}`,
      `written: ${COMMON_PATH}`,
    ]);
    expect(result.writes.map(({ path }) => path)).toEqual([
      absoluteOf(CWD, COMMON_PATH),
    ]);
  });

  test("expand の 2 件目の書き込みが失敗したら、書き込み済みのパスを 1 行ずつ出して 2 で終わり、以降は書かない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [SECOND_TARGET]: STALE_PROMPT,
      [THIRD_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runWithFailingWrite(
      ["expand", TARGET, SECOND_TARGET, THIRD_TARGET],
      files,
      SECOND_CALL,
    );

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(result)).toEqual([
      `error: 書き込みに失敗しました: ${SECOND_TARGET}: ${WRITE_FAILURE_REASON}`,
      `written: ${TARGET}`,
    ]);
    expect(result.writes.map(({ path }) => path)).toEqual([
      absoluteOf(CWD, TARGET),
    ]);
  });

  test("最初の書き込みが失敗したら written 行は出さない", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runWithFailingWrite(["expand", TARGET], files, 1);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(stderrLinesOf(result)).toEqual([
      `error: 書き込みに失敗しました: ${TARGET}: ${WRITE_FAILURE_REASON}`,
    ]);
  });
});

describe("共通文言の内容・パスの検証（CLI）", () => {
  test("expand: 共通文言ファイルが不正なら、何も書かず 2 でエラーを stderr に出す", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: STALE_PROMPT,
      [SECOND_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: toText(["---", "title: x", "---", ...BODY_LINES]),
    });

    // Act
    const result = runIn(["expand", TARGET, SECOND_TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(stderrLinesOf(result)).toEqual([
      expect.stringContaining(`${TARGET}:${BLOCK_START_LINE_NUMBER}:`),
      expect.stringContaining(`${SECOND_TARGET}:${BLOCK_START_LINE_NUMBER}:`),
    ]);
  });

  test("expand: @import のパスがルート外なら、何も書かず 2 で終わる", () => {
    // Arrange
    const files = filesOf(CWD, {
      [TARGET]: promptOf(["古い"], "../outside.md"),
      [SECOND_TARGET]: STALE_PROMPT,
      [COMMON_PATH]: PHRASE_CONTENT,
    });

    // Act
    const result = runIn(["expand", TARGET, SECOND_TARGET], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
  });

  test("check: @import のパスがルート外なら、そのファイルを読まずに 1 で検出する", () => {
    // Arrange
    const outsidePath = "../outside.md";
    const fake = createIo(
      filesOf(CWD, { [TARGET]: promptOf(["本文"], outsidePath) }),
    );
    const readPaths: string[] = [];
    const originalRead = fake.io.readFile;
    fake.io.readFile = (path) => {
      readPaths.push(path);
      return originalRead(path);
    };

    // Act
    const status = runCli(["check", TARGET], fake.io);

    // Assert
    expect(status).toBe(STATUS_FINDINGS);
    expect(readPaths.filter((path) => path.includes("outside"))).toEqual([]);
    expect(stdoutLinesOf(fake)).toEqual([
      expect.stringContaining(`${TARGET}:${BLOCK_START_LINE_NUMBER}:`),
    ]);
  });

  test("apply: 対象ファイルがルート外（..）なら、何も書かず 2 で invalid-file を出す", () => {
    // Arrange
    const plan = planTextOf(
      planJson({
        phrases: [phraseJson({}, [occurrenceJson({ file: "../outside.md" })])],
      }),
    );
    const files = filesOf(CWD, { [PLAN_FILE]: plan });

    // Act
    const result = runIn(["apply", "--plan", PLAN_FILE], files);

    // Assert
    expect(result.status).toBe(STATUS_ERROR);
    expect(result.writes).toEqual([]);
    expect(stderrLinesOf(result)).toContainEqual(
      expect.stringMatching(/^error: invalid-file: /),
    );
  });
});
