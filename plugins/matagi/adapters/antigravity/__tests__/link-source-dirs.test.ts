// Run: vitest run (plugins/matagi/ 配下)

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, test } from "vitest";
import { makeTempDir } from "../../__tests__/helpers/tempDir.ts";
import { LINK_TARGET_DIRS, linkSourceDirs } from "../link-source-dirs.ts";

/** skills / agents / hooks を持つ擬似プラグインルートを作る。 */
const makePluginRoot = () => {
  const root = makeTempDir("antigravity-link-src-");
  mkdirSync(join(root, "skills"));
  mkdirSync(join(root, "agents"));
  mkdirSync(join(root, "hooks"));
  writeFileSync(join(root, "skills", "README.md"), "# skills\n");
  writeFileSync(join(root, "agents", "coder.md"), "# coder\n");
  writeFileSync(join(root, "hooks", "guard.ts"), "// guard\n");
  return root;
};

test("linkSourceDirs: skills / agents / hooks を相対 symlink し rules は作らない", () => {
  const root = makePluginRoot();
  const out = join(makeTempDir(), ".agents", "plugins", "matagi");

  const linked = linkSourceDirs(out, root);

  expect(linked).toEqual(LINK_TARGET_DIRS.map((name) => join(out, name)));
  for (const name of LINK_TARGET_DIRS) {
    const linkPath = join(out, name);
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    // 相対 symlink（git 管理でき、リポジトリを移動しても壊れない）で、解決先がソースと一致する
    expect(isAbsolute(readlinkSync(linkPath))).toBe(false);
    expect(realpathSync(linkPath)).toBe(realpathSync(join(root, name)));
  }
  expect(
    lstatSync(join(out, "rules"), { throwIfNoEntry: false }),
  ).toBeUndefined();
});

test("linkSourceDirs: 再実行しても冪等で、既存の壊れた symlink も張り直せる", () => {
  const root = makePluginRoot();
  const out = makeTempDir();
  symlinkSync(join(out, "missing"), join(out, "hooks"), "dir");
  writeFileSync(join(out, "README.md"), "# matagi\n");

  linkSourceDirs(out, root);
  linkSourceDirs(out, root);

  for (const name of LINK_TARGET_DIRS) {
    expect(realpathSync(join(out, name))).toBe(realpathSync(join(root, name)));
  }
  expect(existsSync(join(out, "README.md"))).toBe(true);
});

test.each([
  ["ソース配下", (root: string) => join(root, ".agents")],
  ["ソースと同一", (root: string) => root],
])(
  "linkSourceDirs: 出力先が%sなら Error にしソースを壊さない",
  (_label, outputOf) => {
    const root = makePluginRoot();

    expect(() => linkSourceDirs(outputOf(root), root)).toThrow(
      /ソース破壊防止/,
    );

    expect(existsSync(join(root, "hooks", "guard.ts"))).toBe(true);
  },
);

test("linkSourceDirs: 出力先がソース配下を指す symlink なら Error にする", () => {
  const root = makePluginRoot();
  const link = join(makeTempDir(), "link");
  symlinkSync(join(root, "skills"), link, "dir");

  expect(() => linkSourceDirs(link, root)).toThrow(/ソース破壊防止/);
});

test("linkSourceDirs: symlink 以外の実ディレクトリがあれば削除せず Error にし他のリンクも作らない", () => {
  const root = makePluginRoot();
  const out = makeTempDir();
  mkdirSync(join(out, "hooks"));
  writeFileSync(join(out, "hooks", "mine.ts"), "// mine\n");

  expect(() => linkSourceDirs(out, root)).toThrow(/symlink ではない/);

  expect(existsSync(join(out, "hooks", "mine.ts"))).toBe(true);
  expect(readdirSync(out)).toEqual(["hooks"]);
});

test("linkSourceDirs: symlink 以外の実ファイルがあれば削除せず Error にする", () => {
  const root = makePluginRoot();
  const out = makeTempDir();
  writeFileSync(join(out, "agents"), "keep\n");

  expect(() => linkSourceDirs(out, root)).toThrow(/symlink ではない/);

  expect(lstatSync(join(out, "agents")).isFile()).toBe(true);
});

test("linkSourceDirs: ソース側に対象ディレクトリが欠けていれば出力先を作らず Error にする", () => {
  const root = makeTempDir("antigravity-missing-src-");
  mkdirSync(join(root, "skills"));
  mkdirSync(join(root, "hooks"));
  const out = join(makeTempDir(), "not-created");

  expect(() => linkSourceDirs(out, root)).toThrow(/リンク元のディレクトリ/);

  expect(existsSync(out)).toBe(false);
});
