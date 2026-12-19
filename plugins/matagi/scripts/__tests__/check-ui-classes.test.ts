import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkUiClassesInSource,
  collectTargetFiles,
  runCli,
} from "../check-ui-classes.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(THIS_DIR, "..", "check-ui-classes.ts");

const runScript = (args: string[]) =>
  spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT_PATH, ...args],
    {
      encoding: "utf8",
    },
  );

const withTempDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "matagi-ui-classes-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("checkUiClassesInSource", () => {
  test.each([
    ['<button className="rounded-lg px-4 py-2">OK</button>'],
    ['<span className="rounded-full bg-blue-500">Tag</span>'],
    ['<div className="rounded-xl p-6">Modal</div>'],
    ['<div className="rounded-none border">Sharp</div>'],
    ['<div className="rounded-lg! hover:rounded-xl! rounded-t-full" />'],
    ['<div className="hover:rounded-lg sm:rounded-t-xl rounded-b-none" />'],
    ['<div className="data-[state=open]:rounded-lg" />'],
  ])("許可された角丸クラスは違反なし: %s", (source) => {
    expect(checkUiClassesInSource(source, "Button.tsx")).toStrictEqual([]);
  });

  test.each([
    ['<div className="rounded-xs p-4" />', "rounded-xs"],
    ['<div className="rounded-md p-4" />', "rounded-md"],
    ['<div className="rounded-sm" />', "rounded-sm"],
    ['<div className="rounded-2xl" />', "rounded-2xl"],
    ['<div className="rounded-3xl" />', "rounded-3xl"],
    ['<div className="rounded-[6px]" />', "rounded-[6px]"],
    ['<div className="rounded-(--radius-card)" />', "rounded-(--radius-card)"],
    ['<div className="rounded p-4" />', "rounded"],
    ['<div className="rounded" />', "rounded"],
    ['<div className="rounded!" />', "rounded!"],
    ['<div className="rounded-md!" />', "rounded-md!"],
    ['<div className="rounded-t p-4" />', "rounded-t"],
    ['<div className="hover:rounded-md" />', "hover:rounded-md"],
    ['<div className="sm:rounded" />', "sm:rounded"],
    ['<div className="!rounded-sm" />', "!rounded-sm"],
    [
      '<div className="dark:focus:rounded-tl-md" />',
      "dark:focus:rounded-tl-md",
    ],
    [
      '<div className="data-[state=open]:rounded-md" />',
      "data-[state=open]:rounded-md",
    ],
    [
      '<div className="aria-[expanded=true]:rounded-sm" />',
      "aria-[expanded=true]:rounded-sm",
    ],
    [
      '<div className="group-[.is-active]:rounded-md" />',
      "group-[.is-active]:rounded-md",
    ],
    [
      '<div className="[@media(hover:hover)]:rounded-md" />',
      "[@media(hover:hover)]:rounded-md",
    ],
    [
      '<div className="group-hover/CardItem:rounded-md" />',
      "group-hover/CardItem:rounded-md",
    ],
  ])("禁止された角丸クラスを検出する: %s -> %s", (source, expectedClass) => {
    const violations = checkUiClassesInSource(source, "Card.tsx");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe("forbidden-radius-class");
    expect(violations[0]?.className).toBe(expectedClass);
    expect(violations[0]?.file).toBe("Card.tsx");
    expect(violations[0]?.line).toBe(1);
  });

  test("同一行の複数違反について正確な line と column を返す", () => {
    const source = '<div className="px-4 rounded-sm rounded-md" />';
    const violations = checkUiClassesInSource(source, "Card.tsx");
    expect(
      violations.map((v) => ({
        className: v.className,
        line: v.line,
        column: v.column,
      })),
    ).toStrictEqual([
      { className: "rounded-sm", line: 1, column: 22 },
      { className: "rounded-md", line: 1, column: 33 },
    ]);
  });

  test("テンプレートリテラルや式内の文字列リテラルも検査する", () => {
    const source = [
      "export const Card = ({ active }: { active: boolean }) => (",
      '  <div className={`px-4 ${active ? "rounded-md" : "rounded-lg"} rounded-sm`}>',
      "    content",
      "  </div>",
      ");",
    ].join("\n");
    const violations = checkUiClassesInSource(source, "Card.tsx");
    expect(
      violations.map((v) => ({ className: v.className, line: v.line })),
    ).toStrictEqual([
      { className: "rounded-md", line: 2 },
      { className: "rounded-sm", line: 2 },
    ]);
  });

  test("JSX テキストのアポストロフィや URL の後でも後続要素を正しく検査する", () => {
    const source = [
      "export const Notice = () => (",
      "  <div>",
      "    <p>Don't click https://example.com/a</p>",
      '    <button className="rounded-md">Go</button>',
      "  </div>",
      ");",
    ].join("\n");
    const violations = checkUiClassesInSource(source, "Notice.tsx");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.className).toBe("rounded-md");
    expect(violations[0]?.line).toBe(4);
  });

  test("JS/TS 正規表現リテラルでレキサーが壊れない", () => {
    const source = [
      "const r1 = /'/;",
      "const r2 = /`/;",
      "const r3 = /https?:\\/\\//;",
      "const r4 = /foo\\/*/;",
      'const cls = `${/\\}/.test(x) ? "rounded-md" : "rounded-lg"}`;',
      'const el = <div className="rounded-sm" />;',
    ].join("\n");
    const violations = checkUiClassesInSource(source, "Regex.tsx");
    expect(
      violations.map((v) => ({ className: v.className, line: v.line })),
    ).toStrictEqual([
      { className: "rounded-md", line: 5 },
      { className: "rounded-sm", line: 6 },
    ]);
  });

  test("文字列内のエスケープ改行・タブを区切りとして扱う", () => {
    const source = [
      'const a = "rounded-lg\\n";',
      'const b = "px-4\\nrounded-md\\trounded-sm";',
    ].join("\n");
    const violations = checkUiClassesInSource(source, "Escaped.ts");
    expect(
      violations.map((v) => ({ className: v.className, line: v.line })),
    ).toStrictEqual([
      { className: "rounded-md", line: 2 },
      { className: "rounded-sm", line: 2 },
    ]);
  });

  test("CRLF 改行を含む複数行クラスで行番号を正しく返す", () => {
    const source = '<div class="px-4\r\n  rounded-md\r\n  rounded-lg" />';
    const violations = checkUiClassesInSource(source, "Crlf.html");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.className).toBe("rounded-md");
    expect(violations[0]?.line).toBe(2);
  });

  test("コメント・通常英語文・非 Tailwind 識別子・スクリプト自身のメッセージは誤検出しない", () => {
    const source = [
      "// rounded-md rounded-sm rounded",
      "/* rounded-3xl */",
      "const rounded = true;",
      'const label = "The corners are rounded nicely";',
      'const msg = "許可: rounded-lg / rounded-xl / rounded-full / rounded-none）";',
      'const icon = "rounded-corners rounded-button rounded-card";',
      'const url = "https://example.com/rounded-sm";',
      'const attr = "data-rounded-md";',
    ].join("\n");
    expect(checkUiClassesInSource(source, "utils.ts")).toStrictEqual([]);

    const selfSource = readFileSync(SCRIPT_PATH, "utf8");
    expect(checkUiClassesInSource(selfSource, SCRIPT_PATH)).toStrictEqual([]);
  });

  test("スタイル定義オブジェクト・ネスト括弧・長い cva 呼び出し内の単独 rounded を検出する", () => {
    const padding = "x".repeat(140);
    const source = [
      "const buttonStyle = {",
      "  base: 'rounded px-4 py-2',",
      "  alt: 'rounded-md bg-white',",
      "};",
      'const a = cn(getBase(), "rounded");',
      'const b = <div className={foo({ a: 1 }) ? "rounded" : "rounded-lg"} />;',
      `const c = cva("${padding}", { variants: { v: { primary: "rounded" } } });`,
    ].join("\n");
    const violations = checkUiClassesInSource(source, "button.tsx");
    expect(
      violations.map((v) => ({ className: v.className, line: v.line })),
    ).toStrictEqual([
      { className: "rounded", line: 2 },
      { className: "rounded-md", line: 3 },
      { className: "rounded", line: 5 },
      { className: "rounded", line: 6 },
      { className: "rounded", line: 7 },
    ]);
  });

  test("HTML の class 属性と HTML コメントを正しく扱う", () => {
    const source = [
      '<!-- <div class="rounded-md"></div> -->',
      '<div class="rounded"></div>',
    ].join("\n");
    const violations = checkUiClassesInSource(source, "index.html");
    expect(violations).toHaveLength(1);
    expect(violations[0]?.className).toBe("rounded");
    expect(violations[0]?.line).toBe(2);
  });
});

describe("collectTargetFiles", () => {
  test("UI ファイルを集め、テスト・stories・node_modules・symlink を除外し重複パスを排除する", () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, "src", "__tests__"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
      const buttonPath = join(dir, "src", "Button.tsx");
      const upperPath = join(dir, "src", "Upper.TSX");
      writeFileSync(buttonPath, '<button className="rounded-lg" />');
      writeFileSync(upperPath, '<button className="rounded-lg" />');
      writeFileSync(
        join(dir, "src", "Button.test.tsx"),
        '<button className="rounded-md" />',
      );
      writeFileSync(
        join(dir, "src", "Button.spec.tsx"),
        '<button className="rounded-md" />',
      );
      writeFileSync(
        join(dir, "src", "Button.stories.tsx"),
        '<button className="rounded-md" />',
      );
      writeFileSync(
        join(dir, "src", "__tests__", "helper.ts"),
        'const a = "rounded-sm";',
      );
      writeFileSync(join(dir, "src", "README.md"), "`rounded-md`");
      writeFileSync(
        join(dir, "node_modules", "pkg", "index.tsx"),
        '<div className="rounded-md" />',
      );
      symlinkSync(dir, join(dir, "src", "loop-link"));

      const files = collectTargetFiles([
        dir,
        buttonPath,
        join(dir, "src", ".", "Button.tsx"),
      ]);
      expect(files).toStrictEqual([buttonPath, upperPath]);
    });
  });
});

describe("CLI プロセス実行", () => {
  test("違反なしは exit 0 + JSON 1行を返す", () => {
    withTempDir((dir) => {
      const okFile = join(dir, "Ok.tsx");
      writeFileSync(okFile, '<div className="rounded-lg" />\n');

      const res = runScript([okFile]);
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expect(res.stdout.endsWith("\n")).toBe(true);
      expect(res.stdout.trimEnd().split("\n")).toHaveLength(1);
      expect(JSON.parse(res.stdout.trim())).toStrictEqual({
        valid: true,
        filesChecked: 1,
        violations: [],
      });
    });
  });

  test("違反ありは exit 1 + violations を返す", () => {
    withTempDir((dir) => {
      const badFile = join(dir, "Bad.tsx");
      writeFileSync(badFile, '<div className="rounded-md" />\n');

      const res = runScript([badFile]);
      expect(res.status).toBe(1);
      expect(res.stderr).toBe("");
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.valid).toBe(false);
      expect(parsed.filesChecked).toBe(1);
      expect(parsed.violations).toHaveLength(1);
      expect(parsed.violations[0].className).toBe("rounded-md");
    });
  });

  test("空ディレクトリは filesChecked: 0 で exit 0 を返す", () => {
    withTempDir((dir) => {
      const res = runScript([dir]);
      expect(res.status).toBe(0);
      expect(JSON.parse(res.stdout.trim())).toStrictEqual({
        valid: true,
        filesChecked: 0,
        violations: [],
      });
    });
  });

  test("-- 以降のハイフン始まりファイル名を検査できる", () => {
    withTempDir((dir) => {
      const dashFile = join(dir, "-card.tsx");
      writeFileSync(dashFile, '<div className="rounded-sm" />\n');

      const res = runScript(["--", dashFile]);
      expect(res.status).toBe(1);
      expect(JSON.parse(res.stdout.trim()).violations).toHaveLength(1);
    });
  });

  test.each([[["--unknown"]], [[]], [["--"]]])(
    "不正引数 %j は exit 2 + stderr のみ返す",
    (args) => {
      const res = runScript(args);
      expect(res.status).toBe(2);
      expect(res.stdout).toBe("");
      expect(res.stderr.length).toBeGreaterThan(0);
    },
  );

  test("存在しないパスは exit 2 + stderr のみ返す", () => {
    withTempDir((dir) => {
      const res = runScript([join(dir, "missing.tsx")]);
      expect(res.status).toBe(2);
      expect(res.stdout).toBe("");
      expect(res.stderr.length).toBeGreaterThan(0);
    });
  });

  test("読み込み不可ファイルは I/O エラーとして exit 2 + stderr のみ返す", () => {
    if (process.getuid?.() === 0) {
      return;
    }
    withTempDir((dir) => {
      const unreadable = join(dir, "secret.tsx");
      writeFileSync(unreadable, '<div className="rounded-md" />\n');
      chmodSync(unreadable, 0o000);
      try {
        const res = runScript([unreadable]);
        expect(res.status).toBe(2);
        expect(res.stdout).toBe("");
        expect(res.stderr.length).toBeGreaterThan(0);
      } finally {
        chmodSync(unreadable, 0o644);
      }
    });
  });

  test("runCli 単体呼び出しで複数ファイルをまとめて検査できる", () => {
    withTempDir((dir) => {
      const f1 = join(dir, "A.tsx");
      const f2 = join(dir, "B.tsx");
      writeFileSync(f1, '<div className="rounded-xl" />');
      writeFileSync(f2, '<div className="rounded-sm" />');

      let stdout = "";
      let stderr = "";
      const code = runCli([f1, f2], {
        writeStdout: (s) => {
          stdout += s;
        },
        writeStderr: (s) => {
          stderr += s;
        },
      });
      expect(code).toBe(1);
      expect(stderr).toBe("");
      const parsed = JSON.parse(stdout.trim());
      expect(parsed.filesChecked).toBe(2);
      expect(parsed.violations).toHaveLength(1);
    });
  });
});
