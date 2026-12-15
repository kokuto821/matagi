import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** 呼び出し側の import.meta.url が、直接実行されたエントリ（symlink 解決後）と一致するかを返す */
export const isDirectRun = (importMetaUrl: string): boolean => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return importMetaUrl === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
};
