// 展開ブロックの検証（食い違い・欠落・構文不正・共通文言ファイルへの混入）。
// 記法の正: shared-rules/prompt-commonization/commonization-rule.md

import type { Finding } from "./findings.ts";
import {
  findingOfParseError,
  findingOfPhraseFailure,
  missingPhraseMessageOf,
  templateDriftMessageOf,
} from "./findings.ts";
import type { ReadFile } from "./markdown-scan.ts";
import {
  IMPORT_END_PATTERN,
  IMPORT_START_PATTERN,
  isInSync,
  isRootRelativePath,
  LINE_BREAK_PATTERN,
  parseImportBlocks,
  phraseLinesOf,
  scannableLinesOf,
  startsWithFrontmatter,
  unclosedFenceLineOf,
} from "./markdown-scan.ts";

const IMPORT_IN_PHRASE_MESSAGE =
  "共通文言ファイルに @import / @end の単独行を含めることはできません";

const FRONTMATTER_IN_PHRASE_MESSAGE =
  "共通文言ファイルに frontmatter を含めることはできません";
const UNCLOSED_FENCE_IN_PHRASE_MESSAGE =
  "共通文言ファイルに閉じていないコードフェンスがあります";

function staleMessageOf(path: string): string {
  return `展開本文が共通文言 ${path} と食い違っています（expand で更新してください）`;
}

// プロンプト中の @import ブロックを検証する。
// 構文不正があるときは構文エラーのみ返し、食い違い・欠落の検証は行わない。
export function checkBlocks(text: string, readPhrase: ReadFile): Finding[] {
  const { blocks, errors } = parseImportBlocks(text);
  if (errors.length > 0) {
    return errors.map(findingOfParseError);
  }

  const findings: Finding[] = [];
  for (const block of blocks) {
    if (!isRootRelativePath(block.path)) {
      findings.push(
        findingOfPhraseFailure("invalid-path", block.startLine, block.path),
      );
      continue;
    }
    const phrase = readPhrase(block.path);
    if (phrase === undefined) {
      findings.push(
        findingOfPhraseFailure("missing-phrase", block.startLine, block.path),
      );
      continue;
    }
    if (!isInSync(block.body, phrase)) {
      findings.push({
        kind: "stale",
        line: block.startLine,
        message: staleMessageOf(block.path),
      });
    }
  }
  return findings;
}

// 共通文言ファイルの内容を検証する（frontmatter・@import / @end の単独行・閉じていないコードフェンス）。
// コードフェンス内の記法例は対象外。
export function checkPhraseFile(content: string): Finding[] {
  const lines = content.split(LINE_BREAK_PATTERN);
  const findings: Finding[] = [];

  if (startsWithFrontmatter(lines)) {
    findings.push({
      kind: "frontmatter-in-phrase",
      line: 1,
      message: FRONTMATTER_IN_PHRASE_MESSAGE,
    });
  }
  for (const { lineNumber, text } of scannableLinesOf(lines)) {
    if (IMPORT_START_PATTERN.test(text) || IMPORT_END_PATTERN.test(text)) {
      findings.push({
        kind: "import-in-phrase",
        line: lineNumber,
        message: IMPORT_IN_PHRASE_MESSAGE,
      });
    }
  }
  const unclosedFenceLine = unclosedFenceLineOf(lines);
  if (unclosedFenceLine !== undefined) {
    findings.push({
      kind: "unclosed-fence-in-phrase",
      line: unclosedFenceLine,
      message: UNCLOSED_FENCE_IN_PHRASE_MESSAGE,
    });
  }
  return findings.sort((a, b) => a.line - b.line);
}

const TEMPLATE_FIXED_SENTENCES: Record<string, readonly string[]> = {
  "plugins/matagi-kaji/template/skills/SKILL.md": [
    "plugins/matagi-kaji/prompt-commons/transition-note.md",
    "plugins/matagi-kaji/prompt-commons/legend-user-and-delegation.md",
  ],
  "plugins/matagi-kaji/template/agents/AGENT.md": [
    "plugins/matagi-kaji/prompt-commons/transition-note.md",
  ],
};

function containsExactLines(
  textLines: readonly string[],
  phraseLines: readonly string[],
): boolean {
  if (
    phraseLines.length === 0 ||
    (phraseLines.length === 1 && phraseLines[0] === "")
  ) {
    return false;
  }
  for (let i = 0; i <= textLines.length - phraseLines.length; i++) {
    if (
      phraseLines.every(
        (phraseLine, offset) => textLines[i + offset] === phraseLine,
      )
    ) {
      return true;
    }
  }
  return false;
}

// テンプレートファイルが参照する共通文言ファイルのパス一覧を返す。
export function templateSourcePathsOf(file: string): readonly string[] {
  return TEMPLATE_FIXED_SENTENCES[file] ?? [];
}

// テンプレート内の素の固定文が、対応する共通文言ファイルと一致しているか検証する。
export function checkTemplateSync(
  file: string,
  text: string,
  readPhrase: ReadFile,
): Finding[] {
  const sources = templateSourcePathsOf(file);
  if (sources.length === 0) {
    return [];
  }
  const textLines = scannableLinesOf(text.split(LINE_BREAK_PATTERN)).map(
    ({ text: line }) => line,
  );
  const findings: Finding[] = [];
  for (const sourcePath of sources) {
    const phrase = readPhrase(sourcePath);
    if (phrase === undefined) {
      findings.push({
        kind: "missing-phrase",
        line: 1,
        message: missingPhraseMessageOf(sourcePath),
      });
      continue;
    }
    const phraseLines = phraseLinesOf(phrase);
    if (!containsExactLines(textLines, phraseLines)) {
      findings.push({
        kind: "template-drift",
        line: 1,
        message: templateDriftMessageOf(sourcePath),
      });
    }
  }
  return findings;
}
