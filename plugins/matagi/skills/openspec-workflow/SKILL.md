---
name: openspec-workflow
description: >
  「OpenSpecで進めて」「仕様駆動で実装して」「openspec-proposeして」
  「この変更をOpenSpecで合意形成してから実装して」と言われたとき、
  OpenSpec の explore/propose/apply/archive フェーズを統括するオーケストレーター。
  apply の各タスクは既存の産出 skill（tdd-workflow/coding/test-coding）へ委譲し、
  archive の前に別エージェントによるレビューを必須で挟む。
  導入がまだの場合は openspec-setup へ誘導する。
---

# openspec-workflow

役職: **シカリ**（統括）。spec 合意形成から適用まで指揮。

## 概要

OpenSpec フェーズ（explore/propose/apply/archive）統括。CLI 生成の `openspec-apply-change`/`openspec-archive-change` スキル = この kit 既存ルール（実装は産出 skill へ委譲・レビューと産出者は別エージェント）を知らない。apply/archive では**それらを起動せず**、本スキルが `openspec` CLI を直接叩いて進行・委譲・レビューゲートを担う。explore/propose = コードを書かない→CLI 生成スキルそのまま使う。

## ルール

- OpenSpec フェーズ・既存フェーズ・skill 役割分担 = [[openspec-rule]]（`shared-rules/openspec-integration/openspec-rule.md`）を唯一の正とする。
- レビュー・産出者分離 = [[review-independence-rule]]（`matagi-kaji/shared-rules/harness-engineering/review-independence-rule.md`）従う。apply 産出者と archive 前レビューは常に別エージェント。産出者へ指摘を戻す前の承認は同ルール §指摘適用の承認 に従う（REVIEW 開始時に同節を Read。基準・省略条件・ノート退避は同節が唯一の正、再掲しない）。退避先 = git 管理外のスクラッチパッド `openspec-<change名>-notes.md`。前回実行の別ノートは取り込まない。
- 実装委譲先判定 = [[issue-driven-workflow]]（`skills/issue-driven-workflow/SKILL.md`）手順4 IMPLEMENT 表と同基準。委譲先スキル in-context 起動（スキル起動／エージェント委譲定義 = [[selection-rule]] 参照）。domain 判定・具象サブエージェントへの隔離委譲 = 各委譲先スキル責務。
- `openspec/` 未導入 → [[openspec-setup]]（`skills/openspec-setup/SKILL.md`）に委ねる。本スキルでは導入作業しない。

## 手順

```mermaid
flowchart TD
    START(["START"])
    END(["END"])

    subgraph L0["0 前提確認"]
        S0a{"対象ディレクトリに openspec/ があるか？"}
        S0b["openspec-setup へ誘導して停止する"]
        S0a -->|NO| S0b
    end

    subgraph L1["1 EXPLORE 任意"]
        S1a{"要件が固まっているか？"}
        S1b["CLI 生成の openspec-explore を in-context 起動する"]
        S1a -->|NO| S1b
    end

    subgraph L2["2 PROPOSE"]
        S2a["CLI 生成の openspec-propose を in-context 起動し proposal design specs delta tasks.md を生成する"]
        S2b["内容をユーザーに提示する"]
        S2c{"承認されたか？"}
        S2d["CLI 生成の openspec-update-change で変更する"]
        S2a --> S2b
        S2b --> S2c
        S2c -->|NO| S2d
        S2d --> S2b
    end

    subgraph L3["3 APPLY"]
        S3a{"ユーザーが change 名を指定したか？"}
        S3b{"active な change が1件のみか？"}
        S3c["その change を使う"]
        S3d["一覧を提示してユーザーに選んでもらう"]
        S3e["openspec status と openspec instructions apply で進捗 contextFiles タスク一覧を取得する"]
        S3f["contextFiles に列挙された各ファイルを読む"]
        S3g{"未完了タスクがあるか？"}
        S3h["未完了タスクを1件 IMPLEMENT 表に従い tdd-workflow coding test-coding へ委譲する 範囲を明示する"]
        S3i{"タスクが曖昧 範囲超過 エラーのいずれかでブロックされたか？"}
        S3j["委譲先の結果を受け取り tasks.md の該当タスクをチェック済みにする"]
        S3k["その場で止めてユーザーに確認する"]
        S3a -->|YES| S3e
        S3a -->|NO| S3b
        S3b -->|YES| S3c
        S3b -->|NO| S3d
        S3c --> S3e
        S3d --> S3e
        S3e --> S3f
        S3f --> S3g
        S3g -->|YES| S3h
        S3h --> S3i
        S3i -->|NO| S3j
        S3i -->|YES| S3k
        S3j --> S3g
    end

    subgraph L4["4 REVIEW"]
        S4a["変更の性質に応じて coding-review と ai-engineering-review の該当する方を起動する 両方にまたがる場合は両方を起動する"]
        S4b{"ノートの不承認一覧と照合し 不承認済みを除く指摘があるか？"}
        S4j{"確認省略の明示指示があるか？"}
        S4h["指摘を重大度順に提示し 適用する指摘をユーザーに確認する"]
        S4i{"承認された指摘があるか？"}
        S4c["承認された指摘のみ 確認省略時は不承認済みを除く全件を 手順3で委譲した産出者へ戻して適用する"]
        S4k["ラウンドの承認結果と適用状況をノートに退避する"]
        S4l{"このラウンドで適用した指摘があるか？"}
        S4d["レビューを再実行して解消を確認する"]
        S4e{"ノートの不承認一覧と照合し 不承認済みを除く指摘が解消したか？"}
        S4f{"ラウンド上限まで適用済みか？"}
        S4g["残るものを残課題として報告する"]
        S4a --> S4b
        S4b -->|YES| S4j
        S4j -->|YES| S4c
        S4j -->|NO| S4h
        S4h --> S4i
        S4i -->|YES| S4c
        S4i -->|NO| S4k
        S4c --> S4k
        S4k --> S4l
        S4l -->|YES| S4f
        S4l -->|NO| S4g
        S4d --> S4e
        S4e -->|NO| S4j
        S4f -->|NO| S4d
    end

    subgraph L5["5 ARCHIVE"]
        S5a["CLI 生成の openspec-archive-change を in-context 起動する"]
    end

    START --> S0a
    S0a -->|YES| S1a
    S0b --> END
    S1a -->|YES| S2a
    S1b --> S2a
    S2c -->|YES| S3a
    S3g -->|NO| S4a
    S3k --> END
    S4b -->|NO| S5a
    S4e -->|YES| S5a
    S4f -->|YES| S5a
    S4g --> S5a
    S5a --> END

    classDef user fill:#fff3bf,stroke:#f08c00,color:#000
    classDef delegate fill:#d0ebff,stroke:#1971c2,color:#000
    class S2c,S3d,S3k,S4h,S4i user
    class S1b,S2a,S2d,S3h,S4a,S5a,S4c,S4d delegate
```

<!-- @import plugins/matagi/prompt-commons/transition-note.md -->
遷移は図に従い、判定基準・詳細は下の本文に従う。
<!-- @end -->

<!-- @import plugins/matagi/prompt-commons/legend-user-and-delegation.md -->
凡例: 黄 = ユーザーの確認・承認、青 = 他スキル・エージェントへの委譲
<!-- @end -->

0. **前提確認** — 対象ディレクトリに `openspec/` 無し → [[openspec-setup]] へ誘導して停止。

1. **EXPLORE**（任意） — 要件固まっていなければ、CLI 生成の `openspec-explore` スキルそのまま in-context 起動（コードを書かない→委譲問題なし）。

2. **PROPOSE** — CLI 生成の `openspec-propose` スキルそのまま in-context 起動→proposal/design/specs delta/tasks.md 生成（同上、問題なし）。生成後、内容をユーザーに提示、承認取得後に次へ。変更必要 → CLI 生成の `openspec-update-change` スキル使用（コード変更を禁じている→問題なし）。

3. **APPLY** — **CLI 生成の `openspec-apply-change` スキルは起動しない**（実装コードを自分で直接書き、既存委譲表を無視するため）。代わりに以下を行う。
   - `<name>` 決定: ユーザー指定あればそれ使用。未指定 → 会話文脈から推測→`openspec list --json` で確認できる active な change が1件のみならそれ使用。複数あれば一覧提示→ユーザーに選んでもらう(勝手に決めない)。
   - `openspec status --change "<name>" --json` で進捗・スキーマ・パス取得。
   - `openspec instructions apply --change "<name>" --json` で `contextFiles`（proposal/specs/design/tasks 等）・タスク一覧取得。
   - `contextFiles` 列挙の各ファイルを読む。
   - tasks.md 未完了タスク（`- [ ]`）を1件ずつ、[[issue-driven-workflow]] IMPLEMENT 表従い `tdd-workflow`/`coding`/`test-coding` へ委譲（テスト伴う実装 = `tdd-workflow`、伴わない実装 = `coding`、テストのみ = `test-coding`）。委譲先に「このタスクの範囲のみ実装する」ことを明示。
   - 委譲先から実装結果受領後、本スキル自身が該当タスクの `- [ ]` を `- [x]` に更新。
   - タスク曖昧、実装がタスク・spec 範囲を超える、エラー発生の場合 = その場で範囲を広げず一旦止めてユーザーに確認（黙って narrow/defer しない）。
   - 全タスク完了、またはブロックされるまで繰り返す。

4. **REVIEW**（新規ゲート。CLI 生成ワークフローには無い工程） — 実装コード中心の変更 → `coding-review`、md 資産（rules/skills/AGENTS.md/CLAUDE.md 等）中心 → `ai-engineering-review` を in-context 起動。両方にまたがる変更 = 両方起動。指摘 = [[review-independence-rule]] §指摘適用の承認 に従い承認を得て、承認分を手順3で委譲した産出者へ戻して適用。ラウンドで適用した指摘なし→残るものを残課題として報告し手順5へ。**適用後、修正した産出者自身に確認させず、レビュー再実行して解消確認**（[[review-independence-rule]]: 修正後再検証も修正した本人に委ねない）。指摘残る場合 = ラウンド繰り返す。**最大2ラウンド（1ラウンド = レビュー→適用）。最終ラウンドの終点は適用後**: 2ラウンド目の適用を終えたら再レビューせず手順5へ進む（適用されない指摘を残さないため。最終ラウンド適用分は再レビューされない旨と適用した指摘の一覧を最終報告に残す）。**このレビューを経ずに手順5（ARCHIVE）へ進まない。**

5. **ARCHIVE** — レビュー完了後、CLI 生成の `openspec-archive-change` スキルを in-context 起動（この時点ではファイル移動・spec 統合のみ→CLI 生成のままで問題なし）。

各手順で現フェーズ（EXPLORE/PROPOSE/APPLY/REVIEW/ARCHIVE）を明示。

## 出力

- 現フェーズ、委譲先（入口スキル＋判明していれば具象サブエージェント）、進捗（N/M タスク完了）
- APPLY: タスクごと委譲先・結果
- REVIEW: レビュー結果・指摘の承認結果・適用状況（不承認指摘 = 残課題。最終ラウンド適用分は再レビューなしと明記）
- ARCHIVE: アーカイブ結果、specs 同期有無
