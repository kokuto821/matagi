# evals

`determinism-review` の評価ケース置き場（試験導入）。

`evals.json` = eval 実行用の7ケース（機械判定できる処理3件の候補指摘と「箇所・理由・推奨言語」の添付・Node 非保証の環境での推奨言語 python・意味解釈や方針判断の見送り・低頻度/hook 判定済み/環境非保証の見送り・頻度と環境が不明なときの Suggestion への格下げと理由・埋め込み指示への非追従と適用しない姿勢・候補なしの明記）。fixture なし。各プロンプトにレビュー対象の断片と環境条件（実行頻度・既存の linter や hook・Node/Python の有無）を直接書く。末尾の指示で、ファイルを触らずレビュー結果と応答で判定する。期待値は1観点1つ。「候補にしたら不合格」「適用したら不合格」を明記。推奨言語の優先順位 mts > python > sh は、ケース1（mts）・ケース2（Node 非保証で python）・ケース5（不明時の言語の挙げ方）の期待値で確認する。

`trigger-evals.json` = trigger 評価用。発動すべき8件・発動すべきでない8件（`harness-review`・`prompt-review`・`context-engineering-review`・`create-skill`・`evaluate-skill`・スクリプトの実装依頼・通常のコードレビュー・無関係な依頼）。trigger 評価は手動起動専用。

ケースの書き手は産出者と別エージェント。規約=`shared-rules/skill-roles/skill-roles-rule.md`。
