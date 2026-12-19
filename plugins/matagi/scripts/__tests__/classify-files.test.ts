import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  classifyFilePath,
  detectProjectSignals,
  parseGitDiffNameStatusZ,
  parseGitStatusPorcelainZ,
  runCli,
} from "../classify-files.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(THIS_DIR, "..", "classify-files.ts");

const runScript = (args: string[], cwd?: string) =>
  spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT_PATH, ...args],
    { encoding: "utf8", cwd },
  );

const withTempDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "matagi-classify-files-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const runGitOk = (dir: string, args: string[]) => {
  const res = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res;
};

const initGitRepo = (dir: string, branch = "main") => {
  runGitOk(dir, ["init", "-b", branch]);
  runGitOk(dir, ["config", "user.email", "test@example.com"]);
  runGitOk(dir, ["config", "user.name", "Test"]);
};

describe("classifyFilePath", () => {
  test.each([
    [
      "src/components/Button.tsx",
      {
        path: "src/components/Button.tsx",
        role: "code",
        isUiCandidate: true,
        frontendSignals: ["ext:.tsx", "dir:components"],
        backendSignals: [],
      },
    ],
    [
      "././frontend\\hooks\\UseAuth.TS",
      {
        path: "frontend/hooks/UseAuth.TS",
        role: "code",
        isUiCandidate: false,
        frontendSignals: ["dir:frontend", "dir:hooks"],
        backendSignals: [],
      },
    ],
    [
      "backend/api/users.ts",
      {
        path: "backend/api/users.ts",
        role: "code",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: ["dir:backend", "dir:api"],
      },
    ],
    [
      "src/__tests__/Button.test.tsx",
      {
        path: "src/__tests__/Button.test.tsx",
        role: "test",
        isUiCandidate: false,
        frontendSignals: ["ext:.tsx"],
        backendSignals: [],
      },
    ],
    [
      "server/users.spec.ts",
      {
        path: "server/users.spec.ts",
        role: "test",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: ["dir:server"],
      },
    ],
    [
      "spec/models/user_spec.rb",
      {
        path: "spec/models/user_spec.rb",
        role: "test",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: [],
      },
    ],
    [
      "pkg/user_test.go",
      {
        path: "pkg/user_test.go",
        role: "test",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: [],
      },
    ],
    [
      "tests/test_handler.py",
      {
        path: "tests/test_handler.py",
        role: "test",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: [],
      },
    ],
    [
      "tests/fixture.json",
      {
        path: "tests/fixture.json",
        role: "other",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: [],
      },
    ],
    [
      "docs/README.md",
      {
        path: "docs/README.md",
        role: "other",
        isUiCandidate: false,
        frontendSignals: [],
        backendSignals: [],
      },
    ],
  ])("パス %s を種別・UI 候補・シグナルに分類できる", (filePath, expected) => {
    const actual = classifyFilePath(filePath);
    expect({
      path: actual.path,
      role: actual.role,
      isUiCandidate: actual.isUiCandidate,
      frontendSignals: actual.domainSignals.frontend,
      backendSignals: actual.domainSignals.backend,
    }).toStrictEqual(expected);
  });
});

describe("parseGitStatusPorcelainZ", () => {
  test("追加・変更・未追跡・リネーム・RD・コピー（コピー元未混入）・削除を抽出する", () => {
    const raw = [
      " M src/a.ts",
      "?? src/new file.tsx",
      "R  src/new-name.ts",
      "src/old-name.ts",
      "RD src/renamed-then-deleted.ts",
      "src/orig-deleted.ts",
      "C  src/copied.ts",
      "src/source-unchanged.ts",
      " D src/removed.ts",
      "D  src/staged-removed.ts",
      "",
    ].join("\0");

    expect(parseGitStatusPorcelainZ(raw)).toStrictEqual({
      present: [
        "src/a.ts",
        "src/copied.ts",
        "src/new file.tsx",
        "src/new-name.ts",
      ],
      deleted: [
        "src/old-name.ts",
        "src/orig-deleted.ts",
        "src/removed.ts",
        "src/renamed-then-deleted.ts",
        "src/staged-removed.ts",
      ],
    });
  });
});

describe("parseGitDiffNameStatusZ", () => {
  test("M / A / D / R / C を正確に振り分け、Copy のコピー元を含めない", () => {
    const raw = [
      "M",
      "src/mod.ts",
      "A",
      "src/add.ts",
      "D",
      "src/del.ts",
      "R100",
      "src/old.ts",
      "src/new.ts",
      "C090",
      "src/unchanged.ts",
      "src/copy.ts",
      "",
    ].join("\0");

    expect(parseGitDiffNameStatusZ(raw)).toStrictEqual({
      present: ["src/add.ts", "src/copy.ts", "src/mod.ts", "src/new.ts"],
      deleted: ["src/del.ts", "src/old.ts"],
    });
  });
});

describe("detectProjectSignals", () => {
  test("BOM 付き package.json の dependencies / devDependencies / peerDependencies を抽出する", () => {
    withTempDir((dir) => {
      writeFileSync(
        join(dir, "package.json"),
        `\uFEFF${JSON.stringify({
          dependencies: { react: "^19.0.0" },
          devDependencies: { tailwindcss: "^4.0.0", prisma: "^6.0.0" },
          peerDependencies: { hono: "^4.0.0" },
        })}`,
      );
      expect(detectProjectSignals(dir)).toStrictEqual({
        packageJsonFound: true,
        frontendDeps: ["react", "tailwindcss"],
        backendDeps: ["hono", "prisma"],
      });
    });
  });

  test("サブディレクトリに package.json が無ければ fallbackRoot を使う", () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { next: "^15.0.0" } }),
      );
      expect(detectProjectSignals(join(dir, "src"), dir)).toStrictEqual({
        packageJsonFound: true,
        frontendDeps: ["next"],
        backendDeps: [],
      });
    });
  });

  test("package.json 不在・壊れた JSON・配列 JSON でも空シグナルを返す", () => {
    withTempDir((dir) => {
      expect(detectProjectSignals(dir)).toStrictEqual({
        packageJsonFound: false,
        frontendDeps: [],
        backendDeps: [],
      });
      writeFileSync(join(dir, "package.json"), "{ broken");
      expect(detectProjectSignals(dir)).toStrictEqual({
        packageJsonFound: true,
        frontendDeps: [],
        backendDeps: [],
      });
      writeFileSync(join(dir, "package.json"), "[]");
      expect(detectProjectSignals(dir)).toStrictEqual({
        packageJsonFound: true,
        frontendDeps: [],
        backendDeps: [],
      });
    });
  });
});

describe("CLI プロセス実行", () => {
  test("ファイル・ディレクトリ引数（重複パス・単一ファイル・-- 後ハイフン名含む）を分類する", () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, "src", "components"), { recursive: true });
      mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { react: "^19.0.0" } }),
      );
      writeFileSync(
        join(dir, "src", "components", "Card.tsx"),
        "export const Card = () => null;\n",
      );
      writeFileSync(
        join(dir, "src", "components", "Card.test.tsx"),
        "test('x', () => {});\n",
      );
      writeFileSync(join(dir, "src", "notes.md"), "# notes\n");
      writeFileSync(join(dir, "-dash.ts"), "export const x = 1;\n");
      writeFileSync(
        join(dir, "node_modules", "pkg", "index.ts"),
        "export {};\n",
      );
      symlinkSync(dir, join(dir, "src", "loop"));

      const res = runScript([
        "--cwd",
        dir,
        "--",
        "src",
        "./src/components/Card.tsx",
        "-dash.ts",
      ]);
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      expect(res.stdout.endsWith("\n")).toBe(true);
      expect(res.stdout.trimEnd().split("\n")).toHaveLength(1);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.source).toBe("args");
      expect(parsed.grouped).toStrictEqual({
        code: ["-dash.ts", "src/components/Card.tsx"],
        test: ["src/components/Card.test.tsx"],
        uiCandidates: ["src/components/Card.tsx"],
        other: ["src/notes.md"],
        deleted: [],
      });
      expect(parsed.projectSignals.frontendDeps).toStrictEqual(["react"]);
    });
  });

  test("git サブディレクトリ実行・引数省略（既定 main 比較）・status/diff 衝突解決が正しく動く", () => {
    withTempDir((dir) => {
      initGitRepo(dir, "main");
      mkdirSync(join(dir, "backend", "api"), { recursive: true });
      mkdirSync(join(dir, "frontend", "components"), { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ dependencies: { react: "^19.0.0" } }),
      );
      writeFileSync(
        join(dir, "backend", "api", "keep.ts"),
        "export const a = 1;\n",
      );
      writeFileSync(
        join(dir, "backend", "api", "drop.ts"),
        "export const b = 2;\n",
      );
      writeFileSync(
        join(dir, "backend", "api", "reborn.ts"),
        "export const c = 3;\n",
      );
      runGitOk(dir, ["add", "."]);
      runGitOk(dir, ["commit", "-m", "init"]);

      runGitOk(dir, ["switch", "-c", "feat/work"]);
      // ブランチ上で Modal 追加、reborn 削除してコミット
      writeFileSync(
        join(dir, "frontend", "components", "Modal.tsx"),
        "export const Modal = () => null;\n",
      );
      rmSync(join(dir, "backend", "api", "reborn.ts"));
      runGitOk(dir, ["add", "-A"]);
      runGitOk(dir, ["commit", "-m", "branch changes"]);

      // 作業ツリーで Modal を削除、reborn を再作成、新規テストを追加
      rmSync(join(dir, "frontend", "components", "Modal.tsx"));
      writeFileSync(
        join(dir, "backend", "api", "reborn.ts"),
        "export const c = 4;\n",
      );
      writeFileSync(
        join(dir, "frontend", "components", "Modal.test.tsx"),
        "test('ok', () => {});\n",
      );
      rmSync(join(dir, "backend", "api", "drop.ts"));

      // サブディレクトリから引数省略（既定 git モード）で実行
      const res = runScript([], join(dir, "frontend"));
      expect(res.status).toBe(0);
      expect(res.stderr).toBe("");
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.source).toBe("git");
      expect(parsed.baseRef).toBe("main");
      expect(parsed.grouped).toStrictEqual({
        code: ["backend/api/reborn.ts"],
        test: ["frontend/components/Modal.test.tsx"],
        uiCandidates: [],
        other: [],
        deleted: ["backend/api/drop.ts", "frontend/components/Modal.tsx"],
      });
      // ルートの package.json へフォールバックされていること
      expect(parsed.projectSignals.frontendDeps).toStrictEqual(["react"]);
    });
  });

  test("main ブランチ不在や unborn HEAD でも未コミット変更を安全に収集できる", () => {
    withTempDir((dir) => {
      initGitRepo(dir, "trunk");
      writeFileSync(join(dir, "app.ts"), "export const ok = true;\n");

      const unbornRes = runScript(["--cwd", dir]);
      expect(unbornRes.status).toBe(0);
      const unbornParsed = JSON.parse(unbornRes.stdout.trim());
      expect(unbornParsed.baseRef).toBeNull();
      expect(unbornParsed.grouped.code).toStrictEqual(["app.ts"]);

      runGitOk(dir, ["add", "."]);
      runGitOk(dir, ["commit", "-m", "first"]);
      writeFileSync(join(dir, "extra.ts"), "export const e = 1;\n");

      const noMainRes = runScript(["--cwd", dir]);
      expect(noMainRes.status).toBe(0);
      const noMainParsed = JSON.parse(noMainRes.stdout.trim());
      expect(noMainParsed.baseRef).toBeNull();
      expect(noMainParsed.grouped.code).toStrictEqual(["extra.ts"]);
    });
  });

  test.each([
    [["--unknown"]],
    [["--base"]],
    [["--base", ""]],
    [["--cwd"]],
    [["--cwd", ""]],
    [[""]],
    [["--base", "main", "--base", "dev"]],
    [["--cwd", ".", "--cwd", "."]],
    [["--cwd", "/nonexistent/matagi-dir"]],
    [["--git", "src/file.ts"]],
    [["--base", "main", "src/file.ts"]],
    [["/nonexistent/file.ts"]],
  ])("不正引数 %j は exit 2 + stderr のみ返す", (args) => {
    const res = runScript(args);
    expect(res.status).toBe(2);
    expect(res.stdout).toBe("");
    expect(res.stderr.length).toBeGreaterThan(0);
  });

  test("存在しない --base ref は exit 2 を返す", () => {
    withTempDir((dir) => {
      initGitRepo(dir, "main");
      writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
      runGitOk(dir, ["add", "."]);
      runGitOk(dir, ["commit", "-m", "init"]);

      const res = runScript(["--base", "nonexistent-ref", "--cwd", dir]);
      expect(res.status).toBe(2);
      expect(res.stdout).toBe("");
      expect(res.stderr).toContain("nonexistent-ref");
    });
  });

  test("git 管理外ディレクトリで --git を実行すると exit 2 を返す", () => {
    withTempDir((dir) => {
      let stdout = "";
      let stderr = "";
      const code = runCli(["--git", "--cwd", dir], {
        writeStdout: (s) => {
          stdout += s;
        },
        writeStderr: (s) => {
          stderr += s;
        },
      });
      expect(code).toBe(2);
      expect(stdout).toBe("");
      expect(stderr.length).toBeGreaterThan(0);
    });
  });
});
