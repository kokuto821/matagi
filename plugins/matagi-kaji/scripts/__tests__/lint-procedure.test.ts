// Run: vitest run scripts (plugins/matagi-kaji/ 配下)
//
// lint-procedure.ts のテスト。手順セクションの mermaid フローチャート検査について、
// 純関数（各規約・適用除外・固定文・凡例・色分け）と CLI・リポジトリガードを検証する。

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { lintProcedureContent } from "../lint-procedure.ts";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = join(TEST_DIR, "..", "lint-procedure.ts");
const BASELINE_PATH = join(TEST_DIR, "..", "lint-procedure-baseline.json");
const REPO_ROOT = join(TEST_DIR, "..", "..", "..", "..");

const runCli = (cwd: string, args: string[] = []) =>
  spawnSync("node", ["--experimental-strip-types", SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });

const withTempDir = (prefix: string, fn: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const writeFixture = (
  base: string,
  relPath: string,
  content: string,
): string => {
  const fullPath = join(base, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
  return fullPath;
};

const VALID_SKILL = [
  "---",
  "name: sample-skill",
  "description: サンプル",
  "---",
  "",
  "# sample-skill",
  "",
  "## 概要",
  "サンプル。",
  "",
  "## 手順",
  "",
  "```mermaid",
  "flowchart TD",
  '    START(["START"])',
  '    END(["END"])',
  "",
  '    subgraph L1["1 入力を確認する"]',
  '        S1a["入力を確認する"]',
  '        S1b{"入力が足りているか？"}',
  '        S1c["ユーザーに確認する"]',
  "        S1a --> S1b",
  "        S1b -->|NO| S1c",
  "        S1c --> S1b",
  "    end",
  "",
  '    subgraph L2["2 実行する"]',
  '        S2a["専門エージェントへ委譲する"]',
  "    end",
  "",
  "    START --> S1a",
  "    S1b -->|YES| S2a",
  "    S2a --> END",
  "",
  "    classDef user fill:#fff3bf,stroke:#f08c00,color:#000",
  "    classDef delegate fill:#d0ebff,stroke:#1971c2,color:#000",
  "    class S1c user",
  "    class S2a delegate",
  "```",
  "",
  "遷移は図に従い、判定基準・詳細は下の本文に従う。",
  "",
  "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲",
  "",
  "1. 入力を確認する。",
  "2. 実行する。",
].join("\n");

describe("lintProcedureContent - 正常系と適用除外", () => {
  test("テンプレート準拠のスキルは違反なし（CRLF も可）", () => {
    expect(lintProcedureContent("SKILL.md", VALID_SKILL)).toEqual([]);
    const crlf = VALID_SKILL.replace(/\n/g, "\r\n");
    expect(lintProcedureContent("SKILL.md", crlf)).toEqual([]);
  });

  test("手順セクションが無いエージェント・スキルはスキップされる", () => {
    const noProc = [
      "---",
      "name: stance-only",
      "description: スタンスのみ",
      "---",
      "",
      "## 概要",
      "指針のみ。",
      "",
      "## 出力フォーマット",
      "- 箇条書き",
    ].join("\n");
    expect(lintProcedureContent("stance-only.md", noProc)).toEqual([]);
  });

  test("@import で囲まれた固定文・凡例を許容する", () => {
    const withImport = VALID_SKILL.replace(
      "遷移は図に従い、判定基準・詳細は下の本文に従う。",
      [
        "<!-- @import plugins/matagi-kaji/prompt-commons/transition-note.md -->",
        "遷移は図に従い、判定基準・詳細は下の本文に従う。",
        "<!-- @end -->",
      ].join("\n"),
    ).replace(
      "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲",
      [
        "<!-- @import plugins/matagi-kaji/prompt-commons/legend-user-and-delegation.md -->",
        "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲",
        "<!-- @end -->",
      ].join("\n"),
    );
    expect(lintProcedureContent("SKILL.md", withImport)).toEqual([]);
  });

  test("呼ばれたときの手順（コロン形式）と # 指示 見出しも検査対象になる", () => {
    const agentStyle = [
      "---",
      "name: sample-agent",
      "description: テスト",
      "---",
      "",
      "あなたは専門家です。",
      "",
      "呼ばれたときの手順:",
      "",
      "```mermaid",
      "flowchart TD",
      '    START(["START"])',
      '    END(["END"])',
      "",
      '    subgraph L1["1 処理する"]',
      '        S1a["処理する"]',
      "    end",
      "",
      "    START --> S1a",
      "    S1a --> END",
      "```",
      "",
      "遷移は図に従い、判定基準・詳細は下の本文に従う。",
    ].join("\n");
    expect(lintProcedureContent("sample-agent.md", agentStyle)).toEqual([]);
  });
});

describe("lintProcedureContent - 手順セクションと mermaid ブロック配置", () => {
  test("手順セクションに mermaid ブロックが無い場合は違反", () => {
    const missing = ["## 手順", "", "1. 手順のみ。"].join("\n");
    const violations = lintProcedureContent("SKILL.md", missing);
    expect(violations.map((v) => v.rule)).toContain(
      "procedure-mermaid-missing",
    );
  });

  test("手順セクションに mermaid ブロックが複数ある場合は違反", () => {
    const multiple = `${VALID_SKILL}\n\n\`\`\`mermaid\nflowchart TD\n\`\`\`\n`;
    const violations = lintProcedureContent("SKILL.md", multiple);
    expect(violations.map((v) => v.rule)).toContain(
      "procedure-mermaid-multiple",
    );
  });

  test("手順見出しの直下に mermaid が無い場合は違反", () => {
    const badPlace = VALID_SKILL.replace(
      "## 手順\n\n```mermaid",
      "## 手順\n\n前置き文章。\n\n```mermaid",
    );
    const violations = lintProcedureContent("SKILL.md", badPlace);
    expect(violations.map((v) => v.rule)).toContain(
      "procedure-mermaid-placement",
    );
  });
});

describe("lintProcedureContent - 方向・終端ノード・レーン・ノードID", () => {
  test("flowchart TD 以外は違反", () => {
    const lr = VALID_SKILL.replace("flowchart TD", "flowchart LR");
    const violations = lintProcedureContent("SKILL.md", lr);
    expect(violations.map((v) => v.rule)).toContain("mermaid-direction");
  });

  test("START / END 欠落や小文字 end は違反", () => {
    const noStartEnd = VALID_SKILL.replace(
      '    START(["START"])\n',
      "",
    ).replace('    END(["END"])\n', '    end(["end"])\n');
    const rules = lintProcedureContent("SKILL.md", noStartEnd).map(
      (v) => v.rule,
    );
    expect(rules).toContain("terminal-start-missing");
    expect(rules).toContain("terminal-end-missing");
    expect(rules).toContain("terminal-case");
  });

  test("subgraph の形式・連番・装飾記号・未クローズを検査する", () => {
    const badSub = VALID_SKILL.replace(
      'subgraph L1["1 入力を確認する"]',
      'subgraph L2["1 入力 — 確認"]',
    );
    const rules = lintProcedureContent("SKILL.md", badSub).map((v) => v.rule);
    expect(rules).toContain("subgraph-format");
  });

  test("subgraph 番号が 1 からの連番でない場合は違反", () => {
    const badSeq = VALID_SKILL.replace(
      'subgraph L2["2 実行する"]',
      'subgraph L3["3 実行する"]',
    ).replace(/S2a/g, "S3a");
    const rules = lintProcedureContent("SKILL.md", badSeq).map((v) => v.rule);
    expect(rules).toContain("subgraph-sequence");
  });

  test("レーン外ノード宣言・ID不一致・レーン内跨ぎエッジを検出する", () => {
    const badNodeId = VALID_SKILL.replace(/S2a/g, "S1x");
    const rules1 = lintProcedureContent("SKILL.md", badNodeId).map(
      (v) => v.rule,
    );
    expect(rules1).toContain("node-id-format");

    const crossInSub = VALID_SKILL.replace(
      "        S1c --> S1b\n    end",
      "        S1c --> S1b\n        S1b -->|YES| S2a\n    end",
    );
    const rules2 = lintProcedureContent("SKILL.md", crossInSub).map(
      (v) => v.rule,
    );
    expect(rules2).toContain("cross-lane-edge-in-subgraph");

    const outsideNode = VALID_SKILL.replace(
      "    START --> S1a",
      '    S9a["レーン外"]\n    START --> S1a',
    );
    const rules3 = lintProcedureContent("SKILL.md", outsideNode).map(
      (v) => v.rule,
    );
    expect(rules3).toContain("node-outside-subgraph");

    const sameLaneOutside = VALID_SKILL.replace(
      "        S1c --> S1b\n    end",
      "    end\n    S1c --> S1b",
    );
    const rules4 = lintProcedureContent("SKILL.md", sameLaneOutside).map(
      (v) => v.rule,
    );
    expect(rules4).toContain("same-lane-edge-outside-subgraph");
  });

  test("END の代わりに Wait や Resume 等の終端形ノードがあっても terminal-end-missing にならない", () => {
    const withWait = VALID_SKILL.replace(
      '    END(["END"])\n',
      '    Wait(["ユーザー応答待ち"])\n',
    ).replace("    S2a --> END", "    S2a --> Wait");
    expect(lintProcedureContent("SKILL.md", withWait)).toEqual([]);
  });

  test("外側コードフェンス内の ```mermaid は手順図として抽出されない", () => {
    const withOuterFence = [
      VALID_SKILL,
      "",
      "````markdown",
      "```mermaid",
      "flowchart LR",
      "```",
      "````",
      "",
      "~~~~markdown",
      "```mermaid",
      "flowchart LR",
      "```",
      "~~~~",
    ].join("\n");
    expect(lintProcedureContent("SKILL.md", withOuterFence)).toEqual([]);
  });
});

describe("lintProcedureContent - 分岐・ラベル文字", () => {
  test("判定ノードの疑問形・YES/NO エッジを検査する", () => {
    const badQuestion = VALID_SKILL.replace(
      'S1b{"入力が足りているか？"}',
      'S1b{"入力確認"}',
    );
    expect(
      lintProcedureContent("SKILL.md", badQuestion).map((v) => v.rule),
    ).toContain("decision-label-question");

    const badEdge = VALID_SKILL.replace("S1b -->|YES| S2a", "S1b -->|OK| S2a");
    const rules = lintProcedureContent("SKILL.md", badEdge).map((v) => v.rule);
    expect(rules).toContain("decision-edge-label");
  });

  test("ラベルの引用符欠落・禁止文字（バッククォート, <, >, #, ;, 読点, 括弧）を検出する", () => {
    const unquoted = VALID_SKILL.replace(
      'S2a["専門エージェントへ委譲する"]',
      "S2a[委譲する]",
    );
    expect(
      lintProcedureContent("SKILL.md", unquoted).map((v) => v.rule),
    ).toContain("label-unquoted");

    const forbidden = VALID_SKILL.replace(
      'S2a["専門エージェントへ委譲する"]',
      'S2a["`agent` へ委譲（詳細）; #1 <x>"]',
    );
    expect(
      lintProcedureContent("SKILL.md", forbidden).map((v) => v.rule),
    ).toContain("label-forbidden-chars");
  });

  test('ラベル内に " を含む引用符付きノードを label-unquoted と誤判定しない', () => {
    const innerQuotes = VALID_SKILL.replace(
      'END(["END"])',
      'END(["END"])\n    Wait(["\\"待機\\" 状態"])',
    )
      .replace(
        'S2a["専門エージェントへ委譲する"]',
        'S2a["\\"agent\\" へ委譲する"]',
      )
      .replace(
        'S1b{"入力が足りているか？"}',
        'S1b{"\\"入力\\" が足りているか？"}',
      );
    expect(lintProcedureContent("SKILL.md", innerQuotes)).toEqual([]);
  });
});

describe("lintProcedureContent - classDef / class / 固定文 / 凡例", () => {
  test("classDef の色定義不一致・未使用・未定義・インデント・配置位置を検出する", () => {
    const badColor = VALID_SKILL.replace(
      "fill:#fff3bf,stroke:#f08c00,color:#000",
      "fill:#ffffff,stroke:#000,color:#000",
    );
    expect(
      lintProcedureContent("SKILL.md", badColor).map((v) => v.rule),
    ).toContain("classdef-definition");

    const badIndent = VALID_SKILL.replace(
      "    class S1c user",
      "  class S1c user",
    );
    expect(
      lintProcedureContent("SKILL.md", badIndent).map((v) => v.rule),
    ).toContain("class-indent");

    const unusedDef = VALID_SKILL.replace("    class S2a delegate\n", "");
    expect(
      lintProcedureContent("SKILL.md", unusedDef).map((v) => v.rule),
    ).toContain("classdef-unused");

    const missingDef = VALID_SKILL.replace(
      "    classDef user fill:#fff3bf,stroke:#f08c00,color:#000\n",
      "",
    );
    expect(
      lintProcedureContent("SKILL.md", missingDef).map((v) => v.rule),
    ).toContain("classdef-missing");
  });

  test("図直下の固定文と凡例の欠落・不一致を検出する", () => {
    const noNote = VALID_SKILL.replace(
      "遷移は図に従い、判定基準・詳細は下の本文に従う。\n\n",
      "",
    );
    expect(
      lintProcedureContent("SKILL.md", noNote).map((v) => v.rule),
    ).toContain("transition-note-missing");

    const wrongLegend = VALID_SKILL.replace(
      "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲",
      "凡例: 黄 = ユーザーの確認・承認",
    );
    expect(
      lintProcedureContent("SKILL.md", wrongLegend).map((v) => v.rule),
    ).toContain("legend-mismatch");
  });
});

describe("CLI", () => {
  test("ファイル・ディレクトリ・リポジトリルートを引数で検査でき exit 0/1/2 を返す", () => {
    withTempDir("lint-proc-cli-", (dir) => {
      const skillFile = writeFixture(
        dir,
        "plugins/sample/skills/ok-skill/SKILL.md",
        VALID_SKILL,
      );
      expect(runCli(dir, [skillFile]).status).toBe(0);
      expect(runCli(dir, [dirname(skillFile)]).status).toBe(0);
      expect(runCli(dir, []).status).toBe(0);

      writeFixture(
        dir,
        "plugins/sample/agents/bad-agent.md",
        "## 呼ばれたときの手順\n\n手順のみ。\n",
      );
      const ng = runCli(dir, []);
      expect(ng.status).toBe(1);
      expect(ng.stderr).toBe("");
      const parsed = JSON.parse(ng.stdout);
      expect(parsed.valid).toBe(false);
      expect(parsed.violations[0].file).toBe(
        "plugins/sample/agents/bad-agent.md",
      );
      expect(typeof parsed.violations[0].line).toBe("number");

      const err = runCli(dir, ["--bad-flag"]);
      expect(err.status).toBe(2);
      expect(err.stdout).toBe("");
      expect(err.stderr.length).toBeGreaterThan(0);
    });
  });
});

const countByFileRule = (
  items: ReadonlyArray<{ file: string; rule: string }>,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { file, rule } of items) {
    const key = `${file}\0${rule}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe("リポジトリガード", () => {
  test("(file, rule) 件数比較は line ずれを許容し、増加・減少を検出する", () => {
    const baseline = [
      { file: "a.md", rule: "r1" },
      { file: "a.md", rule: "r1" },
      { file: "b.md", rule: "r2" },
    ];
    const shifted = [
      { file: "a.md", rule: "r1", line: 99 },
      { file: "a.md", rule: "r1", line: 120 },
      { file: "b.md", rule: "r2", line: 5 },
    ];
    expect(countByFileRule(shifted)).toEqual(countByFileRule(baseline));

    const added = [...shifted, { file: "b.md", rule: "r2", line: 10 }];
    expect(countByFileRule(added)).not.toEqual(countByFileRule(baseline));

    const shrunk = shifted.slice(1);
    expect(countByFileRule(shrunk)).not.toEqual(countByFileRule(baseline));
  });

  test.skipIf(!existsSync(join(REPO_ROOT, ".git")))(
    "このリポジトリの違反件数が (file, rule) ごとにベースラインと一致する",
    () => {
      const result = runCli(REPO_ROOT, [REPO_ROOT]);
      expect([0, 1]).toContain(result.status);
      expect(result.stderr).toBe("");
      const parsed = JSON.parse(result.stdout) as {
        valid: boolean;
        violations: Array<{ file: string; line: number; rule: string }>;
      };
      const baseline = JSON.parse(
        readFileSync(BASELINE_PATH, "utf8"),
      ) as Array<{
        file: string;
        rule: string;
      }>;
      expect(countByFileRule(parsed.violations)).toEqual(
        countByFileRule(baseline),
      );
    },
  );
});
