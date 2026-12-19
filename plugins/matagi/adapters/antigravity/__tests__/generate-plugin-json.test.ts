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
  type ClaudePluginManifest,
  generatePluginJson,
  PLUGIN_SCHEMA_URL,
  toAntigravityManifest,
} from "../generate-plugin-json.ts";

const VALID_SOURCE: ClaudePluginManifest = {
  name: "matagi",
  description: "マタギ開発ハーネス",
};

const makeSourceRoot = () => {
  const root = makeTempDir("antigravity-plugin-source-");
  mkdirSync(join(root, ".claude-plugin"));
  return root;
};

const hasTmp = (dir: string) =>
  readdirSync(dir).filter((name) => name.endsWith(".tmp"));

test("toAntigravityManifest: $schema・name・description を返し hooks 等の余分なフィールドは含めない", () => {
  const source = {
    name: "matagi",
    version: "0.1.0",
    description: "説明文",
    hooks: { PreToolUse: [] },
  } as ClaudePluginManifest;

  const manifest = toAntigravityManifest(source);

  expect(manifest).toEqual({
    $schema: "https://antigravity.google/schemas/v1/plugin.json",
    name: "matagi",
    version: "0.1.0",
    description: "説明文",
  });
  expect(manifest.$schema).toBe(PLUGIN_SCHEMA_URL);
});

test("toAntigravityManifest: description が無ければキー自体を持たない", () => {
  const manifest = toAntigravityManifest({ name: "matagi_01-beta" });

  expect(manifest).toEqual({
    $schema: PLUGIN_SCHEMA_URL,
    name: "matagi_01-beta",
    version: "0.1.0",
  });
  expect("description" in manifest).toBe(false);
});

test.each(["matagi", "Matagi_1", "my-plugin-09", "A"])(
  "toAntigravityManifest: 仕様適合する name %j を受理する",
  (name) => {
    expect(toAntigravityManifest({ name }).name).toBe(name);
  },
);

test.each([
  ["空文字", ""],
  ["空白を含む", "my plugin"],
  ["ドットを含む", "my.plugin"],
  ["スラッシュを含む", "a/b"],
  ["日本語", "マタギ"],
  ["undefined", undefined],
  ["数値", 123],
])(
  "toAntigravityManifest: 不正な name（%s）は Error にする",
  (_label, name) => {
    expect(() => toAntigravityManifest({ name })).toThrow(/プラグイン名/);
  },
);

test("toAntigravityManifest: description が文字列以外なら Error にする", () => {
  expect(() =>
    toAntigravityManifest({ name: "matagi", description: 42 }),
  ).toThrow(/description/);
});

test("generatePluginJson: plugin.json を出力し $schema を付与して .tmp を残さない", () => {
  const dir = makeTempDir();

  const outputPath = generatePluginJson(dir, {}, VALID_SOURCE);

  expect(outputPath).toBe(join(dir, "plugin.json"));
  const raw = readFileSync(outputPath, "utf-8");
  expect(raw.endsWith("\n")).toBe(true);
  expect(JSON.parse(raw)).toEqual({
    $schema: PLUGIN_SCHEMA_URL,
    name: "matagi",
    version: "0.1.0",
    description: "マタギ開発ハーネス",
  });
  expect(hasTmp(dir)).toEqual([]);
});

test("generatePluginJson: 既存 plugin.json があり force 無しなら失敗し何も書かない", () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, "plugin.json"), "original\n");

  expect(() => generatePluginJson(dir, {}, VALID_SOURCE)).toThrow(/--force/);

  expect(readFileSync(join(dir, "plugin.json"), "utf-8")).toBe("original\n");
});

test("generatePluginJson: force 有りなら既存 plugin.json を上書きする", () => {
  const dir = makeTempDir();
  writeFileSync(join(dir, "plugin.json"), "original\n");

  generatePluginJson(dir, { force: true }, VALID_SOURCE);

  expect(JSON.parse(readFileSync(join(dir, "plugin.json"), "utf-8")).name).toBe(
    "matagi",
  );
});

test("generatePluginJson: name 検証に失敗した場合は出力先を作らず何も書かない", () => {
  const dir = join(makeTempDir(), "not-created");

  expect(() =>
    generatePluginJson(dir, {}, { name: "invalid name!" }),
  ).toThrow();

  expect(existsSync(dir)).toBe(false);
});

test("generatePluginJson: 未作成の出力先ディレクトリを作成する", () => {
  const dir = join(makeTempDir(), "nested", ".agents", "plugins", "matagi");

  generatePluginJson(dir, {}, VALID_SOURCE);

  expect(existsSync(join(dir, "plugin.json"))).toBe(true);
});

test.each([
  ["ソースと同一", (root: string) => root],
  ["ソース配下", (root: string) => join(root, ".claude-plugin", "out")],
])(
  "generatePluginJson: 出力先が%sなら Error にし何も書かない",
  (_label, outputOf) => {
    const sourceRoot = makeSourceRoot();
    const output = outputOf(sourceRoot);

    expect(() =>
      generatePluginJson(output, {}, VALID_SOURCE, sourceRoot),
    ).toThrow(/ソース破壊防止/);

    expect(existsSync(join(output, "plugin.json"))).toBe(false);
  },
);

test("generatePluginJson: 出力先がソース配下を指す symlink なら Error にしソースに書かない", () => {
  const sourceRoot = makeSourceRoot();
  const link = join(makeTempDir(), "link");
  symlinkSync(join(sourceRoot, ".claude-plugin"), link, "dir");

  expect(() => generatePluginJson(link, {}, VALID_SOURCE, sourceRoot)).toThrow(
    /ソース破壊防止/,
  );

  expect(existsSync(join(sourceRoot, ".claude-plugin", "plugin.json"))).toBe(
    false,
  );
});

test("generatePluginJson: 壊れた symlink の plugin.json は force 無しなら Error にし書き込まない", () => {
  const dir = makeTempDir();
  const missing = join(dir, "missing.json");
  symlinkSync(missing, join(dir, "plugin.json"));

  expect(() => generatePluginJson(dir, {}, VALID_SOURCE)).toThrow(/--force/);

  expect(existsSync(missing)).toBe(false);
  expect(readlinkSync(join(dir, "plugin.json"))).toBe(missing);
});

test("generatePluginJson: 壊れた symlink の plugin.json は force 有りなら通常ファイルへ置換できる", () => {
  const dir = makeTempDir();
  const missing = join(dir, "missing.json");
  symlinkSync(missing, join(dir, "plugin.json"));

  generatePluginJson(dir, { force: true }, VALID_SOURCE);

  expect(existsSync(missing)).toBe(false);
  expect(lstatSync(join(dir, "plugin.json")).isSymbolicLink()).toBe(false);
  expect(hasTmp(dir)).toEqual([]);
});

test("generatePluginJson: --force 時に plugin.json がソース内実ファイルへの symlink でもソースは不変で通常ファイルになる", () => {
  const sourceRoot = makeSourceRoot();
  const sourceFile = join(sourceRoot, ".claude-plugin", "precious.json");
  writeFileSync(sourceFile, "original\n");
  const out = makeTempDir();
  symlinkSync(sourceFile, join(out, "plugin.json"));

  generatePluginJson(out, { force: true }, VALID_SOURCE, sourceRoot);

  expect(readFileSync(sourceFile, "utf-8")).toBe("original\n");
  expect(lstatSync(join(out, "plugin.json")).isSymbolicLink()).toBe(false);
  expect(hasTmp(out)).toEqual([]);
});

test("generatePluginJson: --force 時に plugin.json がハードリンクでもリンク元 inode は不変で別 inode になる", () => {
  const sourceRoot = makeSourceRoot();
  const sourceFile = join(sourceRoot, ".claude-plugin", "precious.json");
  writeFileSync(sourceFile, "original\n");
  const out = makeTempDir();
  const outputPath = join(out, "plugin.json");
  linkSync(sourceFile, outputPath);
  const inodeBefore = statSync(sourceFile).ino;

  generatePluginJson(out, { force: true }, VALID_SOURCE, sourceRoot);

  expect(readFileSync(sourceFile, "utf-8")).toBe("original\n");
  expect(statSync(sourceFile).ino).toBe(inodeBefore);
  expect(statSync(outputPath).ino).not.toBe(inodeBefore);
});

test("generatePluginJson: plugin.json がディレクトリなら --force でも Error にし .tmp を残さない", () => {
  const dir = makeTempDir();
  const outputPath = join(dir, "plugin.json");
  mkdirSync(outputPath);
  writeFileSync(join(outputPath, "keep.txt"), "keep\n");

  expect(() => generatePluginJson(dir, { force: true }, VALID_SOURCE)).toThrow(
    /置換できません/,
  );

  expect(lstatSync(outputPath).isDirectory()).toBe(true);
  expect(readdirSync(outputPath)).toEqual(["keep.txt"]);
  expect(hasTmp(dir)).toEqual([]);
});
