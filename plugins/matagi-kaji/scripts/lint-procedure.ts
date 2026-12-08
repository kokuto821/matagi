#!/usr/bin/env -S node --experimental-strip-types
/**
 * スキル・エージェントの手順セクションにある mermaid フローチャートの静的検査。
 * plugins/* /skills/* /SKILL.md と plugins/* /agents/*.md（README.md 除く）を検査し、
 * JSON 1 行 { valid, violations } を標準出力へ出す。
 *
 * 使い方: node --experimental-strip-types lint-procedure.ts [<path>...]
 * 引数省略時は cwd をリポジトリルートとして検査する。
 * exit 0 = 違反なし / 1 = 違反あり / 2 = 引数・I/O エラー（stderr のみ、stdout は空）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isDirectRun } from "../../matagi/scripts/is-direct-run.ts";

export interface ProcedureViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

export interface ProcedureLintResult {
  valid: boolean;
  violations: ProcedureViolation[];
}

const FRONTMATTER_RE = /^---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$)/;
const HEADING_PROC_RE = /^(#{1,6})\s+(?:手順|指示|呼ばれたときの手順)\s*$/;
const LABEL_PROC_RE = /^呼ばれたときの手順[:：]\s*$/;
const ANY_HEADING_RE = /^(#{1,6})\s+\S/;
const ANY_LABEL_RE = /^[^\s#].*[:：]\s*$/;
const TERMINAL_QUOTED_RE = /^([A-Za-z0-9_]+)\(\["(.*)"\]\)$/;
const TERMINAL_UNQUOTED_RE = /^([A-Za-z0-9_]+)\(\[([^\]]*)\]\)$/;
const EDGE_RE =
  /^([A-Za-z0-9_]+)\s*(?:-->|-.->|==>)(?:\|([^|]*)\|)?\s*([A-Za-z0-9_]+)$/;
const PROCESS_QUOTED_RE = /^([A-Za-z0-9_]+)\["(.*)"\]$/;
const PROCESS_UNQUOTED_RE = /^([A-Za-z0-9_]+)\[([^\]]*)\]$/;
const DECISION_QUOTED_RE = /^([A-Za-z0-9_]+)\{"(.*)"\}$/;
const DECISION_UNQUOTED_RE = /^([A-Za-z0-9_]+)\{([^}]*)\}$/;
const FORBIDDEN_LABEL_CHAR_RE = /[`<>#;、()（）]/;

const CLASSDEF_EXPECTED: Record<string, string> = {
  user: "classDef user fill:#fff3bf,stroke:#f08c00,color:#000",
  delegate: "classDef delegate fill:#d0ebff,stroke:#1971c2,color:#000",
};

const TRANSITION_NOTE = "遷移は図に従い、判定基準・詳細は下の本文に従う。";
const LEGEND_USER = "凡例: 黄 = ユーザーの確認・承認";
const LEGEND_DELEGATE = "凡例: 青 = 他スキル・エージェントへの委譲";
const LEGEND_BOTH =
  "凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲";

const SUBGRAPH_FORMAT_RE = /^subgraph\s+(L(\d+))\["(\d+)\s+([^"—]+)"\]$/;

interface FenceState {
  char: "`" | "~";
  length: number;
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})\s*$/;

const matchFenceOpen = (
  line: string,
): (FenceState & { info: string }) | null => {
  const match = line.match(FENCE_OPEN_RE);
  if (!match) {
    return null;
  }
  const char = match[1][0] as "`" | "~";
  const info = match[2].trim();
  if (char === "`" && info.includes("`")) {
    return null;
  }
  return { char, length: match[1].length, info };
};

const matchFenceClose = (line: string, fence: FenceState): boolean => {
  const match = line.match(FENCE_CLOSE_RE);
  return (
    match !== null &&
    match[1][0] === fence.char &&
    match[1].length >= fence.length
  );
};

interface ProcedureSection {
  headingLine: number;
  startIndex: number;
  endIndex: number;
}

/**
 * 1ファイルにつき単一の手順セクションのみ存在する前提で、先頭の一致箇所を返す。
 */
const findProcedureSection = (lines: string[]): ProcedureSection | null => {
  let startIdx = 0;
  const joined = lines.join("\n");
  const fmMatch = joined.match(FRONTMATTER_RE);
  if (fmMatch) {
    startIdx = fmMatch[0].replace(/\n$/, "").split("\n").length;
  }

  let fence: FenceState | null = null;
  let headingLine = -1;
  let headingLevel = 0;
  let isLabelHeading = false;

  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== null) {
      if (matchFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = matchFenceOpen(line);
    if (open) {
      fence = { char: open.char, length: open.length };
      continue;
    }
    const hMatch = line.match(HEADING_PROC_RE);
    if (hMatch) {
      headingLine = i;
      headingLevel = hMatch[1].length;
      isLabelHeading = false;
      // 単一の手順セクション前提のため、最初の見出しで打ち切る
      break;
    }
    if (LABEL_PROC_RE.test(line)) {
      headingLine = i;
      headingLevel = 2;
      isLabelHeading = true;
      break;
    }
  }

  if (headingLine === -1) {
    return null;
  }

  let endIndex = lines.length;
  fence = null;
  for (let i = headingLine + 1; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== null) {
      if (matchFenceClose(line, fence)) {
        fence = null;
      }
      continue;
    }
    const open = matchFenceOpen(line);
    if (open) {
      fence = { char: open.char, length: open.length };
      continue;
    }
    const nextH = line.match(ANY_HEADING_RE);
    if (nextH && nextH[1].length <= headingLevel) {
      endIndex = i;
      break;
    }
    if (isLabelHeading && ANY_LABEL_RE.test(line)) {
      endIndex = i;
      break;
    }
  }

  return {
    headingLine: headingLine + 1,
    startIndex: headingLine + 1,
    endIndex,
  };
};

interface MermaidBlock {
  startLine: number;
  endIndex: number;
  contentLines: Array<{ lineNum: number; raw: string }>;
}

const extractMermaidBlocks = (
  lines: string[],
  startIndex: number,
  endIndex: number,
): MermaidBlock[] => {
  const blocks: MermaidBlock[] = [];
  let outerFence: FenceState | null = null;
  let i = startIndex;
  while (i < endIndex) {
    const line = lines[i];
    if (outerFence !== null) {
      if (matchFenceClose(line, outerFence)) {
        outerFence = null;
      }
      i += 1;
      continue;
    }
    const open = matchFenceOpen(line);
    if (!open) {
      i += 1;
      continue;
    }
    if (open.char === "`" && open.info === "mermaid") {
      const startLine = i + 1;
      const contentLines: Array<{ lineNum: number; raw: string }> = [];
      let j = i + 1;
      while (j < endIndex && !matchFenceClose(lines[j], open)) {
        contentLines.push({ lineNum: j + 1, raw: lines[j] });
        j += 1;
      }
      blocks.push({ startLine, endIndex: j, contentLines });
      i = j + 1;
      continue;
    }
    outerFence = { char: open.char, length: open.length };
    i += 1;
  }
  return blocks;
};

interface PostItem {
  lineNum: number;
  text: string;
}

const readPostMermaidItems = (
  lines: string[],
  afterFenceIndex: number,
  endIndex: number,
): PostItem[] => {
  const items: PostItem[] = [];
  let i = afterFenceIndex;
  while (i < endIndex && items.length < 2) {
    const trimmed = lines[i].trim();
    if (trimmed === "") {
      i += 1;
      continue;
    }
    if (/^<!--\s*@import\b/.test(trimmed)) {
      const inner: string[] = [];
      const startLine = i + 1;
      i += 1;
      while (i < endIndex && !/^<!--\s*@end\s*-->$/.test(lines[i].trim())) {
        const innerTrimmed = lines[i].trim();
        if (innerTrimmed !== "") {
          inner.push(innerTrimmed);
        }
        i += 1;
      }
      items.push({ lineNum: startLine, text: inner.join("\n") });
      i += 1;
      continue;
    }
    items.push({ lineNum: i + 1, text: trimmed });
    i += 1;
  }
  return items;
};

const lintMermaidBlock = (
  file: string,
  block: MermaidBlock,
): {
  violations: ProcedureViolation[];
  hasUser: boolean;
  hasDelegate: boolean;
} => {
  const violations: ProcedureViolation[] = [];
  const add = (line: number, rule: string, message: string): void => {
    violations.push({ file, line, rule, message });
  };

  const nonEmpty = block.contentLines.filter((l) => l.raw.trim() !== "");
  if (nonEmpty.length === 0 || nonEmpty[0].raw.trim() !== "flowchart TD") {
    const dirLine = nonEmpty[0]?.lineNum ?? block.startLine;
    add(dirLine, "mermaid-direction", "1行目は flowchart TD にしてください");
  }

  let seenSubgraph = false;
  let currentSubgraph: { num: number; line: number } | null = null;
  let expectedSubgraphNum = 1;
  let seenCrossEdges = false;
  let seenClassSection = false;
  let reportedClassPlacement = false;

  const declaredNodes = new Map<
    string,
    { line: number; kind: "terminal" | "process" | "decision" }
  >();
  const decisionNodes = new Map<string, number>();
  const outgoingEdges = new Map<
    string,
    Array<{ line: number; label: string | null }>
  >();
  const classDefs = new Map<string, number>();
  const classUsages: Array<{ line: number; cls: string; nodes: string[] }> = [];

  for (const { lineNum, raw } of block.contentLines) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed === "flowchart TD") {
      continue;
    }

    if (trimmed.startsWith("classDef ") || trimmed.startsWith("class ")) {
      seenClassSection = true;
      if (!/^ {4}\S/.test(raw)) {
        add(
          lineNum,
          "class-indent",
          "classDef / class 文のインデントは 4 スペースにしてください",
        );
      }
      if (trimmed.startsWith("classDef ")) {
        const parts = trimmed.split(/\s+/);
        const clsName = parts[1] ?? "";
        const expected = CLASSDEF_EXPECTED[clsName];
        if (!expected) {
          add(
            lineNum,
            "classdef-unknown",
            `未定義の色クラス "${clsName}" です（user または delegate のみ可）`,
          );
        } else {
          classDefs.set(clsName, lineNum);
          if (trimmed !== expected) {
            add(
              lineNum,
              "classdef-definition",
              `classDef ${clsName} は "${expected}" に統一してください`,
            );
          }
        }
      } else {
        const clsMatch = trimmed.match(/^class\s+([^\s]+)\s+([A-Za-z0-9_-]+)$/);
        if (clsMatch) {
          const nodes = clsMatch[1]
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          classUsages.push({ line: lineNum, cls: clsMatch[2], nodes });
        }
      }
      continue;
    }

    if (seenClassSection && !reportedClassPlacement) {
      reportedClassPlacement = true;
      add(
        lineNum,
        "class-placement",
        "classDef / class 文はブロック末尾にまとめて配置してください",
      );
    }

    if (trimmed.startsWith("subgraph ")) {
      if (currentSubgraph !== null) {
        add(
          lineNum,
          "subgraph-unclosed",
          "前の subgraph が end で閉じられていません",
        );
      }
      if (seenCrossEdges) {
        add(
          lineNum,
          "subgraph-after-edges",
          "レーン跨ぎエッジより前にすべての subgraph を配置してください",
        );
      }
      seenSubgraph = true;
      const subMatch = trimmed.match(SUBGRAPH_FORMAT_RE);
      if (!subMatch || subMatch[2] !== subMatch[3]) {
        add(
          lineNum,
          "subgraph-format",
          'subgraph は L<n>["<n> <見出し>"] 形式（装飾記号「—」なし）にしてください',
        );
        const fallbackNum = trimmed.match(/^subgraph\s+L(\d+)/);
        currentSubgraph = {
          num: fallbackNum ? Number(fallbackNum[1]) : expectedSubgraphNum,
          line: lineNum,
        };
      } else {
        const num = Number(subMatch[2]);
        if (num !== expectedSubgraphNum) {
          add(
            lineNum,
            "subgraph-sequence",
            `subgraph 番号は ${expectedSubgraphNum} から連番にしてください（実際: ${num}）`,
          );
        }
        expectedSubgraphNum = num + 1;
        currentSubgraph = { num, line: lineNum };
      }
      continue;
    }

    if (trimmed === "end") {
      currentSubgraph = null;
      continue;
    }

    const termQuoted = trimmed.match(TERMINAL_QUOTED_RE);
    const termUnquoted = !termQuoted
      ? trimmed.match(TERMINAL_UNQUOTED_RE)
      : null;
    if (termQuoted || termUnquoted) {
      const id = (termQuoted ?? termUnquoted)?.[1] ?? "";
      const label = (termQuoted ?? termUnquoted)?.[2] ?? "";
      if (termUnquoted) {
        add(
          lineNum,
          "label-unquoted",
          '終端ノードのラベルは "..." で囲んでください',
        );
      }
      if (FORBIDDEN_LABEL_CHAR_RE.test(label)) {
        add(
          lineNum,
          "label-forbidden-chars",
          `ラベル "${label}" に禁止文字（\` < > # ; 、 ( )）が含まれています`,
        );
      }
      if (
        (id.toLowerCase() === "start" && id !== "START") ||
        (id.toLowerCase() === "end" && id !== "END") ||
        (id === "START" && label !== "START") ||
        (id === "END" && label !== "END")
      ) {
        add(
          lineNum,
          "terminal-case",
          '開始・終了ノードは START(["START"]) / END(["END"]) の大文字に統一してください',
        );
      }
      if (currentSubgraph !== null) {
        add(
          lineNum,
          "terminal-in-subgraph",
          "終端ノードは subgraph に入れず先頭で宣言してください",
        );
      } else if (seenSubgraph) {
        add(
          lineNum,
          "terminal-placement",
          "終端ノードは最初の subgraph より前（先頭）で宣言してください",
        );
      }
      declaredNodes.set(id, { line: lineNum, kind: "terminal" });
      continue;
    }

    const edgeMatch = trimmed.match(EDGE_RE);
    if (edgeMatch) {
      const from = edgeMatch[1];
      const edgeLabel = edgeMatch[2] !== undefined ? edgeMatch[2].trim() : null;
      const list = outgoingEdges.get(from) ?? [];
      list.push({ line: lineNum, label: edgeLabel });
      outgoingEdges.set(from, list);

      if (currentSubgraph !== null) {
        const laneRe = new RegExp(`^S${currentSubgraph.num}[a-z]+$`);
        if (!laneRe.test(from) || !laneRe.test(edgeMatch[3])) {
          add(
            lineNum,
            "cross-lane-edge-in-subgraph",
            "レーン跨ぎ・終端エッジは全 subgraph の後にまとめて書いてください",
          );
        }
      } else {
        seenCrossEdges = true;
        const fromLane = from.match(/^S(\d+)[a-z]+$/);
        const toLane = edgeMatch[3].match(/^S(\d+)[a-z]+$/);
        if (fromLane && toLane && fromLane[1] === toLane[1]) {
          add(
            lineNum,
            "same-lane-edge-outside-subgraph",
            `同一レーン L${fromLane[1]} 内のエッジは subgraph 内に書いてください`,
          );
        }
      }
      continue;
    }

    const procQuoted = trimmed.match(PROCESS_QUOTED_RE);
    const procUnquoted = !procQuoted
      ? trimmed.match(PROCESS_UNQUOTED_RE)
      : null;
    const decQuoted =
      !procQuoted && !procUnquoted ? trimmed.match(DECISION_QUOTED_RE) : null;
    const decUnquoted =
      !procQuoted && !procUnquoted && !decQuoted
        ? trimmed.match(DECISION_UNQUOTED_RE)
        : null;

    if (procQuoted || procUnquoted || decQuoted || decUnquoted) {
      const isDecision = Boolean(decQuoted || decUnquoted);
      const id =
        (procQuoted ?? procUnquoted ?? decQuoted ?? decUnquoted)?.[1] ?? "";
      const label =
        (procQuoted ?? procUnquoted ?? decQuoted ?? decUnquoted)?.[2] ?? "";

      if (procUnquoted || decUnquoted) {
        add(
          lineNum,
          "label-unquoted",
          `ノード "${id}" のラベルは "..." で囲んでください`,
        );
      }
      if (FORBIDDEN_LABEL_CHAR_RE.test(label)) {
        add(
          lineNum,
          "label-forbidden-chars",
          `ラベル "${label}" に禁止文字（\` < > # ; 、 ( )）が含まれています`,
        );
      }
      if (currentSubgraph === null) {
        add(
          lineNum,
          "node-outside-subgraph",
          `ノード "${id}" は subgraph 内で宣言してください`,
        );
      } else {
        const laneIdRe = new RegExp(`^S${currentSubgraph.num}[a-z]+$`);
        if (!laneIdRe.test(id)) {
          add(
            lineNum,
            "node-id-format",
            `レーン L${currentSubgraph.num} のノード ID "${id}" は S${currentSubgraph.num}<英小文字> 形式にしてください`,
          );
        }
      }
      if (isDecision) {
        if (!label.endsWith("か？")) {
          add(
            lineNum,
            "decision-label-question",
            `判定ノード "${id}" のラベルは「〜か？」の疑問形にしてください`,
          );
        }
        decisionNodes.set(id, lineNum);
      }
      declaredNodes.set(id, {
        line: lineNum,
        kind: isDecision ? "decision" : "process",
      });
    }
  }

  if (currentSubgraph !== null) {
    add(
      currentSubgraph.line,
      "subgraph-unclosed",
      "subgraph が end で閉じられていません",
    );
  }

  if (!declaredNodes.has("START")) {
    add(
      block.startLine,
      "terminal-start-missing",
      '開始ノード START(["START"]) がありません',
    );
  }
  const hasExitTerminal = Array.from(declaredNodes.entries()).some(
    ([id, info]) =>
      id === "END" ||
      (info.kind === "terminal" &&
        id.toLowerCase() !== "start" &&
        id.toLowerCase() !== "end"),
  );
  if (!hasExitTerminal) {
    add(
      block.startLine,
      "terminal-end-missing",
      '終了ノード END(["END"]) または終端形ノードがありません',
    );
  }

  for (const [decId, decLine] of decisionNodes) {
    const edges = outgoingEdges.get(decId) ?? [];
    for (const edge of edges) {
      if (edge.label !== "YES" && edge.label !== "NO") {
        add(
          edge.line,
          "decision-edge-label",
          `判定ノード "${decId}" から出るエッジのラベルは YES または NO にしてください`,
        );
      }
    }
    const hasYes = edges.some((e) => e.label === "YES");
    const hasNo = edges.some((e) => e.label === "NO");
    if (edges.length !== 2 || !hasYes || !hasNo) {
      add(
        decLine,
        "decision-edge-count",
        `判定ノード "${decId}" から出るエッジは -->|YES| と -->|NO| の 2 本にしてください`,
      );
    }
  }

  const usedClasses = new Set<string>();
  for (const usage of classUsages) {
    usedClasses.add(usage.cls);
    if (!classDefs.has(usage.cls)) {
      add(
        usage.line,
        "classdef-missing",
        `class で参照されている "${usage.cls}" の classDef 定義がありません`,
      );
    }
    for (const nodeId of usage.nodes) {
      if (!declaredNodes.has(nodeId)) {
        add(
          usage.line,
          "class-unknown-node",
          `class で指定されたノード "${nodeId}" が図内に存在しません`,
        );
      }
    }
  }
  for (const [clsName, defLine] of classDefs) {
    if (!usedClasses.has(clsName)) {
      add(
        defLine,
        "classdef-unused",
        `該当ノードが無い classDef ${clsName} は定義しないでください`,
      );
    }
  }

  return {
    violations,
    hasUser: usedClasses.has("user"),
    hasDelegate: usedClasses.has("delegate"),
  };
};

/** 手順セクションの mermaid フローチャートを静的検査する。純関数。 */
export const lintProcedureContent = (
  file: string,
  content: string,
): ProcedureViolation[] => {
  const lines = content.split(/\r?\n/);
  const section = findProcedureSection(lines);
  if (section === null) {
    return [];
  }

  const blocks = extractMermaidBlocks(
    lines,
    section.startIndex,
    section.endIndex,
  );
  if (blocks.length === 0) {
    return [
      {
        file,
        line: section.headingLine,
        rule: "procedure-mermaid-missing",
        message: "手順セクションに mermaid フローチャートがありません",
      },
    ];
  }

  const violations: ProcedureViolation[] = [];
  if (blocks.length > 1) {
    for (const extra of blocks.slice(1)) {
      violations.push({
        file,
        line: extra.startLine,
        rule: "procedure-mermaid-multiple",
        message: "手順セクション内の mermaid ブロックは 1 つだけにしてください",
      });
    }
  }

  const firstBlock = blocks[0];
  for (let i = section.startIndex; i < firstBlock.startLine - 1; i++) {
    if (lines[i].trim() !== "") {
      violations.push({
        file,
        line: i + 1,
        rule: "procedure-mermaid-placement",
        message: "手順見出しの直下に mermaid ブロックを配置してください",
      });
      break;
    }
  }

  const blockResult = lintMermaidBlock(file, firstBlock);
  violations.push(...blockResult.violations);

  const postItems = readPostMermaidItems(
    lines,
    firstBlock.endIndex + 1,
    section.endIndex,
  );

  const firstItem = postItems[0];
  if (!firstItem || firstItem.text !== TRANSITION_NOTE) {
    violations.push({
      file,
      line: firstItem?.lineNum ?? firstBlock.endIndex + 1,
      rule: "transition-note-missing",
      message: `図直下に固定文 "${TRANSITION_NOTE}" を置いてください`,
    });
  }

  const expectedLegend =
    blockResult.hasUser && blockResult.hasDelegate
      ? LEGEND_BOTH
      : blockResult.hasUser
        ? LEGEND_USER
        : blockResult.hasDelegate
          ? LEGEND_DELEGATE
          : null;

  const secondItem =
    firstItem && firstItem.text === TRANSITION_NOTE
      ? postItems[1]
      : postItems[0];

  if (expectedLegend !== null) {
    if (!secondItem || secondItem.text !== expectedLegend) {
      violations.push({
        file,
        line: secondItem?.lineNum ?? firstBlock.endIndex + 1,
        rule: "legend-mismatch",
        message: `色分けに対応する凡例 "${expectedLegend}" を置いてください`,
      });
    }
  } else if (secondItem?.text.startsWith("凡例:")) {
    violations.push({
      file,
      line: secondItem.lineNum,
      rule: "legend-mismatch",
      message: "色分けを使用していないため凡例行は不要です",
    });
  }

  return violations;
};

const toPosixRel = (base: string, target: string): string =>
  relative(base, target).split("\\").join("/") || basename(target);

const lintFile = (filePath: string, baseDir: string): ProcedureViolation[] => {
  const abs = resolve(filePath);
  return lintProcedureContent(
    toPosixRel(baseDir, abs),
    readFileSync(abs, "utf8"),
  );
};

const collectRepoViolations = (root: string): ProcedureViolation[] => {
  const pluginsDir = join(root, "plugins");
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    return [];
  }
  const violations: ProcedureViolation[] = [];
  for (const pluginEntry of readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!pluginEntry.isDirectory()) {
      continue;
    }
    const pluginDir = join(pluginsDir, pluginEntry.name);
    const skillsDir = join(pluginDir, "skills");
    if (existsSync(skillsDir) && statSync(skillsDir).isDirectory()) {
      for (const skillEntry of readdirSync(skillsDir, {
        withFileTypes: true,
      })) {
        if (!skillEntry.isDirectory()) {
          continue;
        }
        const skillFile = join(skillsDir, skillEntry.name, "SKILL.md");
        if (existsSync(skillFile) && statSync(skillFile).isFile()) {
          violations.push(...lintFile(skillFile, root));
        }
      }
    }
    const agentsDir = join(pluginDir, "agents");
    if (existsSync(agentsDir) && statSync(agentsDir).isDirectory()) {
      for (const agentEntry of readdirSync(agentsDir, {
        withFileTypes: true,
      })) {
        if (
          agentEntry.isFile() &&
          agentEntry.name.endsWith(".md") &&
          agentEntry.name !== "README.md"
        ) {
          violations.push(...lintFile(join(agentsDir, agentEntry.name), root));
        }
      }
    }
  }
  return violations;
};

const sortViolations = (
  violations: ProcedureViolation[],
): ProcedureViolation[] =>
  [...violations].sort((a, b) => {
    if (a.file !== b.file) {
      return a.file.localeCompare(b.file);
    }
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.rule.localeCompare(b.rule);
  });

const fail = (message: string): never => {
  process.stderr.write(`lint-procedure: ${message}\n`);
  return process.exit(2);
};

const lintTarget = (target: string, cwd: string): ProcedureViolation[] => {
  const resolved = resolve(cwd, target);
  if (!existsSync(resolved)) {
    fail(`パスが存在しません: ${target}`);
  }
  const stat = statSync(resolved);
  if (stat.isDirectory()) {
    const pluginsDir = join(resolved, "plugins");
    if (existsSync(pluginsDir) && statSync(pluginsDir).isDirectory()) {
      return collectRepoViolations(resolved);
    }
    const directSkill = join(resolved, "SKILL.md");
    if (existsSync(directSkill) && statSync(directSkill).isFile()) {
      return lintFile(directSkill, cwd);
    }
    fail(`検査対象のスキルまたはリポジトリルートではありません: ${target}`);
  }
  if (stat.isFile()) {
    const name = basename(resolved);
    if (name === "SKILL.md" || (name.endsWith(".md") && name !== "README.md")) {
      return lintFile(resolved, cwd);
    }
    fail(`検査対象のスキルまたはエージェントファイルではありません: ${target}`);
  }
  fail(`通常ファイルまたはディレクトリではありません: ${target}`);
};

const main = (): void => {
  const args = process.argv.slice(2);
  const option = args.find((arg) => arg.startsWith("-"));
  if (option !== undefined) {
    fail(`未知のオプションです: ${option}`);
  }
  const cwd = process.cwd();
  const targets = args.length === 0 ? [cwd] : args;
  const rawViolations: ProcedureViolation[] = [];
  try {
    for (const target of targets) {
      rawViolations.push(...lintTarget(target, cwd));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fail(`読み込みに失敗しました: ${message}`);
  }
  const violations = sortViolations(rawViolations);
  const result: ProcedureLintResult = {
    valid: violations.length === 0,
    violations,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.valid ? 0 : 1;
};

if (isDirectRun(import.meta.url)) {
  main();
}
