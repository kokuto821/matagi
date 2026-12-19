# matagi (Antigravity plugin)

matagi を Google Antigravity プラグインとして配置したものです。`skills`/`agents`/`hooks` は `plugins/matagi/adapters/antigravity/link-source-dirs.ts` で張る `plugins/matagi/` への symlink、`plugin.json`/`hooks.json` は変換スクリプト（`generate-plugin-json.ts` / `generate-hooks-json.ts`）の生成物（git 管理外）です。中身を直接編集しないでください。source of truth は `plugins/matagi/` です。
