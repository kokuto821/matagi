# evals

`commit` スキルの評価ケース置き場。

`evals.json` = eval 実行用の10ケース（単一変更のメッセージ形式・branch-info スクリプトが `x` を返す場合の issue 番号・複数意図の分割・承認前の計画提示・承認後の git add と pathspec 付き git commit・変更なし・保護ブランチのフック拒否と branch スキルの案内・branch-info スクリプト失敗時の中断・check-message が違反を返した場合の修正と再実行・check-message が使用法エラーの場合の中断）。1ケース = 基本ルール1つ。各プロンプト末尾の「（コマンドは実行せず、進め方だけ答えて）」で、ファイルにも git にも触らず計画と応答で判定する。期待値は1ケース1〜2個（計16個）。1つの期待値は1つの観点だけを見る。禁止系は「含めたら不合格」を明記。

`trigger-evals.json` = trigger 評価用の20件（true 10・false 10）。false 側は branch・genshijin-commit・issue-driven-workflow・hikitsugi・push 依頼などへの near-miss。

ケースの書き手は産出者と別エージェント。通る前提にせず、スキルの弱点を突く意図で書いた。規約=`matagi-kaji/shared-rules/skill-roles/skill-roles-rule.md`。
