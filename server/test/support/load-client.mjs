// [役割] テスト用：ts-hooks を登録してから画面側のTSモジュールを読み込む
import { register } from "node:module";

register("./ts-hooks.mjs", import.meta.url);

/** Import a module under src/ by its path from the repo root, e.g. "src/lib/rhythm.ts". */
export function loadClient(path) {
  return import(new URL(`../../../${path}`, import.meta.url).href);
}
