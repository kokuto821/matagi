# matagi

issue駆動開発・TDD・コーディング等 駆動開発系コンテンツ source of truth プラグイン本体。ハーネス作成系（プロンプト・コンテキスト設計・ステアリング構成レビュー）= `matagi-kaji` プラグイン担当。

## ディレクトリ

- `skills/` … Claude Code スキル（`SKILL.md`）
- `shared-rules/` … Claude 従うルール（参照層。`[[link]]` 必要時参照）
- `documents/` … 人間インプット仕様・調査ドキュメント
- `knowledge/` … 開発経験・知見メモ（AI 記録）
- `agents/` … サブエージェント定義
- `prompt-commons/` … プロンプト間で共通化した定型文の共通文言ファイル（`@import` で参照。`matagi-kaji` の `prompt-commonization` 使用）
- `scripts/` … 複数スキルが共通で呼ぶスクリプト（ブランチ名解析など、モデル判断を要さない決定論的処理）
- `template/` … スキル・エージェント等テンプレート
- `.claude-plugin/` … 本プラグインマニフェスト
