// Run: vitest run (plugins/matagi/ 配下)

import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { makeTempDir } from "../../__tests__/helpers/tempDir.ts";
import {
  assertShellSafePath,
  type ClaudePluginManifest,
  generateHooksJson,
  hookScriptName,
  toAntigravityHooks,
} from "../generate-hooks-json.ts";

const ROOT = "/opt/plugin-root";

const commandOf = (script: string) =>
  `node --experimental-strip-types "\${CLAUDE_PLUGIN_ROOT}/hooks/${script}"`;

const manifestOf = (
  ...hooks: { event?: string; script: string; timeout?: number }[]
): ClaudePluginManifest => {
  const result: NonNullable<ClaudePluginManifest["hooks"]> = {};
  for (const { event = "PreToolUse", script, timeout } of hooks) {
    result[event] ??= [{ matcher: "Edit|Write", hooks: [] }];
    result[event][0].hooks.push({
      type: "command",
      command: commandOf(script),
      ...(timeout === undefined ? {} : { timeout }),
    });
  }
  return { hooks: result };
};

const makeSourceRoot = () => {
  const root = makeTempDir("antigravity-hooks-source-");
  mkdirSync(join(root, "hooks"));
  return root;
};

const hasTmp = (dir: string) =>
  readdirSync(dir).filter((name) => name.endsWith(".tmp"));

const GUARD_MANIFEST = manifestOf({
  script: "protected-branch-guard.ts",
  timeout: 5,
});

test("hookScriptName: 引用符内の .ts パスからファイル名を抽出する", () => {
  expect(hookScriptName(commandOf("pr-merge-guard.ts"))).toBe(
    "pr-merge-guard.ts",
  );
});

test("assertShellSafePath: 安全なパスは例外を投げない", () => {
  expect(() =>
    assertShellSafePath("/home/user/my repo/.agents/plugins/matagi"),
  ).not.toThrow();
});

test.each([
  ["二重引用符", '/tmp/a"b'],
  ["ドル記号", "/tmp/a$b"],
  ["バッククォート", "/tmp/a`b"],
  ["バックスラッシュ", "/tmp/a\\b"],
  ["改行", "/tmp/a\nb"],
  ["NUL", "/tmp/a\u0000b"],
  ["DEL", "/tmp/a\u007Fb"],
])("assertShellSafePath: %s を含むパスを拒否する", (_label, path) => {
  expect(() => assertShellSafePath(path)).toThrow(/安全に扱えない/);
});

test("toAntigravityHooks: protected-branch-guard の matcher は run_command|edit_file|write_file でイベント別形式になる", () => {
  const manifest = toAntigravityHooks(
    manifestOf({ script: "protected-branch-guard.ts", timeout: 5 }),
    ROOT,
  );

  expect(manifest).toEqual({
    matagi: {
      PreToolUse: [
        {
          matcher: "run_command|edit_file|write_file",
          hooks: [
            {
              type: "command",
              command: `node --experimental-strip-types "${ROOT}/hooks/protected-branch-guard.ts"`,
              timeout: 5,
            },
          ],
        },
      ],
    },
  });
});

test("toAntigravityHooks: pr-merge-guard の matcher は run_command", () => {
  const manifest = toAntigravityHooks(
    manifestOf(
      { script: "protected-branch-guard.ts", timeout: 5 },
      { script: "pr-merge-guard.ts", timeout: 5 },
    ),
    ROOT,
  );

  expect(manifest.matagi.PreToolUse).toHaveLength(2);
  expect(manifest.matagi.PreToolUse[1]).toEqual({
    matcher: "run_command",
    hooks: [
      {
        type: "command",
        command: `node --experimental-strip-types "${ROOT}/hooks/pr-merge-guard.ts"`,
        timeout: 5,
      },
    ],
  });
});

test("toAntigravityHooks: antigravity-manifest-sync は静かに除外し空イベントキーも出力しない", () => {
  const manifest = toAntigravityHooks(
    manifestOf(
      { event: "PreToolUse", script: "protected-branch-guard.ts" },
      { event: "PostToolUse", script: "antigravity-manifest-sync.ts" },
    ),
    ROOT,
  );

  expect(Object.keys(manifest.matagi)).toEqual(["PreToolUse"]);
  expect(manifest.matagi.PostToolUse).toBeUndefined();
});

test("toAntigravityHooks: 未知のフックは Error にする", () => {
  const source = manifestOf(
    { script: "protected-branch-guard.ts" },
    { script: "unknown-hook.ts" },
  );

  expect(() => toAntigravityHooks(source, ROOT)).toThrow(/unknown-hook\.ts/);
});

test("toAntigravityHooks: .ts を参照しないコマンドは未対応として Error にする", () => {
  const source: ClaudePluginManifest = {
    hooks: {
      PreToolUse: [
        { matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] },
      ],
    },
  };

  expect(() => toAntigravityHooks(source, ROOT)).toThrow(/echo hi/);
});

test("toAntigravityHooks: protected-branch-guard が欠落していれば Error にする", () => {
  expect(() =>
    toAntigravityHooks(manifestOf({ script: "pr-merge-guard.ts" }), ROOT),
  ).toThrow(/protected-branch-guard\.ts/);
});

test.each([
  ["hooks キー無し", {}],
  ["hooks が空オブジェクト", { hooks: {} }],
])(
  "toAntigravityHooks: %sなら Error にする",
  (_label, source: ClaudePluginManifest) => {
    expect(() => toAntigravityHooks(source, ROOT)).toThrow(
      /protected-branch-guard\.ts/,
    );
  },
);

test.each(["Pre Tool", "Pre.Tool", 'Pre"Tool', "Pre\nTool", ""])(
  "toAntigravityHooks: 不正な event 名 %j は Error にする",
  (event) => {
    const source = manifestOf({ event, script: "protected-branch-guard.ts" });

    expect(() => toAntigravityHooks(source, ROOT)).toThrow(/event 名/);
  },
);

test("toAntigravityHooks: timeout があれば引き継ぎ、無ければキー自体を持たない", () => {
  const manifest = toAntigravityHooks(
    manifestOf(
      { script: "protected-branch-guard.ts", timeout: 10 },
      { script: "pr-merge-guard.ts" },
    ),
    ROOT,
  );

  expect(manifest.matagi.PreToolUse[0].hooks[0].timeout).toBe(10);
  expect("timeout" in manifest.matagi.PreToolUse[1].hooks[0]).toBe(false);
});

test("toAntigravityHooks: 安全でない pluginRoot は Error にする", () => {
  expect(() =>
    toAntigravityHooks(
      manifestOf({ script: "protected-branch-guard.ts" }),
      '/tmp/a"b',
    ),
  ).toThrow(/安全に扱えない/);
});

test("generateHooksJson: hooks.json を出力し、出力先の絶対パスを埋め込み .tmp を残さない", () => {
  const dir = makeTempDir();

  const outputPath = generateHooksJson(dir, {}, GUARD_MANIFEST);

  expect(outputPath).toBe(join(dir, "hooks.json"));
  const raw = readFileSync(outputPath, "utf-8");
  expect(raw.endsWith("\n")).toBe(true);
  const parsed = JSON.parse(raw);
  expect(parsed).toEqual({
    matagi: {
      PreToolUse: [
        {
          matcher: "run_command|edit_file|write_file",
          hooks: [
            {
              type: "command",
              command: `node --experimental-strip-types "${dir}/hooks/protected-branch-guard.ts"`,
              timeout: 5,
            },
          ],
        },
      ],
    },
  });
  expect(hasTmp(dir)).toEqual([]);
});

test("generateHooksJson: 既存 hooks.json があり force 無しなら失敗し何も書かない", () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, "hooks.json"), "original\n");

  expect(() => generateHooksJson(dir, {}, GUARD_MANIFEST)).toThrow(/--force/);

  expect(readFileSync(join(dir, "hooks.json"), "utf-8")).toBe("original\n");
});

test("generateHooksJson: force 有りなら既存 hooks.json を上書きする", () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, "hooks.json"), "original\n");

  generateHooksJson(dir, { force: true }, GUARD_MANIFEST);

  const parsed = JSON.parse(readFileSync(join(dir, "hooks.json"), "utf-8"));
  expect(parsed.matagi.PreToolUse).toHaveLength(1);
});

test("generateHooksJson: 変換に失敗した場合は出力先を作らず何も書かない", () => {
  const dir = join(makeTempDir(), "not-created");

  expect(() =>
    generateHooksJson(dir, {}, manifestOf({ script: "pr-merge-guard.ts" })),
  ).toThrow();

  expect(existsSync(dir)).toBe(false);
});

test("generateHooksJson: 未作成の出力先ディレクトリを作成する", () => {
  const dir = join(makeTempDir(), "nested", ".agents", "plugins", "matagi");

  generateHooksJson(dir, {}, GUARD_MANIFEST);

  expect(existsSync(join(dir, "hooks.json"))).toBe(true);
});

test.each([
  ["ソースと同一", (root: string) => root],
  ["ソース配下", (root: string) => join(root, "hooks", ".agents")],
])(
  "generateHooksJson: 出力先が%sなら Error にし何も書かない",
  (_label, outputOf) => {
    const sourceRoot = makeSourceRoot();
    const output = outputOf(sourceRoot);

    expect(() =>
      generateHooksJson(output, {}, GUARD_MANIFEST, sourceRoot),
    ).toThrow(/ソース破壊防止/);

    expect(existsSync(join(output, "hooks.json"))).toBe(false);
  },
);

test("generateHooksJson: 出力先がソース配下を指す symlink なら Error にしソースに書かない", () => {
  const sourceRoot = makeSourceRoot();
  const link = join(makeTempDir(), "link");
  symlinkSync(join(sourceRoot, "hooks"), link, "dir");

  expect(() => generateHooksJson(link, {}, GUARD_MANIFEST, sourceRoot)).toThrow(
    /ソース破壊防止/,
  );

  expect(existsSync(join(sourceRoot, "hooks", "hooks.json"))).toBe(false);
});

test("generateHooksJson: 壊れた symlink の hooks.json は force 無しなら Error にし書き込まない", () => {
  const dir = makeTempDir();
  const missing = join(dir, "missing.json");
  symlinkSync(missing, join(dir, "hooks.json"));

  expect(() => generateHooksJson(dir, {}, GUARD_MANIFEST)).toThrow(/--force/);

  expect(existsSync(missing)).toBe(false);
  expect(readlinkSync(join(dir, "hooks.json"))).toBe(missing);
});

test("generateHooksJson: 壊れた symlink の hooks.json は force 有りなら通常ファイルへ置換できる", () => {
  const dir = makeTempDir();
  const missing = join(dir, "missing.json");
  symlinkSync(missing, join(dir, "hooks.json"));

  generateHooksJson(dir, { force: true }, GUARD_MANIFEST);

  expect(existsSync(missing)).toBe(false);
  expect(lstatSync(join(dir, "hooks.json")).isSymbolicLink()).toBe(false);
  expect(hasTmp(dir)).toEqual([]);
});

test("generateHooksJson: --force 時に hooks.json がソース内実ファイルへの symlink でもソースは不変で通常ファイルになる", () => {
  const sourceRoot = makeSourceRoot();
  const sourceFile = join(sourceRoot, "hooks", "precious.json");
  writeFileSync(sourceFile, "original\n");
  const out = makeTempDir();
  symlinkSync(sourceFile, join(out, "hooks.json"));

  generateHooksJson(out, { force: true }, GUARD_MANIFEST, sourceRoot);

  expect(readFileSync(sourceFile, "utf-8")).toBe("original\n");
  expect(lstatSync(join(out, "hooks.json")).isSymbolicLink()).toBe(false);
  expect(hasTmp(out)).toEqual([]);
});

test("generateHooksJson: --force 時に hooks.json がハードリンクでもリンク元 inode は不変で別 inode になる", () => {
  const sourceRoot = makeSourceRoot();
  const sourceFile = join(sourceRoot, "hooks", "precious.json");
  writeFileSync(sourceFile, "original\n");
  const out = makeTempDir();
  const outputPath = join(out, "hooks.json");
  linkSync(sourceFile, outputPath);
  const inodeBefore = statSync(sourceFile).ino;

  generateHooksJson(out, { force: true }, GUARD_MANIFEST, sourceRoot);

  expect(readFileSync(sourceFile, "utf-8")).toBe("original\n");
  expect(statSync(sourceFile).ino).toBe(inodeBefore);
  expect(statSync(outputPath).ino).not.toBe(inodeBefore);
});

test("generateHooksJson: hooks.json がディレクトリなら --force でも Error にし .tmp を残さない", () => {
  const dir = makeTempDir();
  const outputPath = join(dir, "hooks.json");
  mkdirSync(outputPath);
  writeFileSync(join(outputPath, "keep.txt"), "keep\n");

  expect(() => generateHooksJson(dir, { force: true }, GUARD_MANIFEST)).toThrow(
    /置換できません/,
  );

  expect(lstatSync(outputPath).isDirectory()).toBe(true);
  expect(readdirSync(outputPath)).toEqual(["keep.txt"]);
  expect(hasTmp(dir)).toEqual([]);
});
