// [役割] 自動ステムのつなぎ役（runAutoStems）のテスト：アップロード済みパートの扱い・保存失敗・分離失敗
import test from "node:test";
import assert from "node:assert/strict";
import { runAutoStems } from "../auto-stems.mjs";

const fakeSeparate = (parts) => async () => ({ model: "htdemucs", dir: "/tmp/x", stems: parts.map((part) => ({ part, path: `/tmp/x/${part}.wav` })), cleanup: async () => { fakeSeparate.cleaned += 1; } });
fakeSeparate.cleaned = 0;
const base = { mainPath: "/in.wav", config: { python: "python3", model: "htdemucs", timeoutMs: 1000 }, decode: async (path) => ({ envelope: [], frameSec: 0.01, path }) };

test("uploaded parts are skipped for analysis but every part is saved", async () => {
  const saved = [];
  const result = await runAutoStems({ ...base, uploadedParts: new Set(["bass"]), separate: fakeSeparate(["bass", "drums", "vocal"]), save: async (stem) => { saved.push(stem.part); return { part: stem.part, bytes: 1 }; } });
  assert.deepEqual(result.sources.map((s) => s.label), ["drums", "vocal"]);
  assert.deepEqual(result.summary.parts, ["drums", "vocal"]);
  assert.deepEqual(saved, ["bass", "drums", "vocal"]);
  assert.equal(result.stored.length, 3);
  assert.deepEqual(result.warnings, []);
});

test("a save failure undoes the saves so far and becomes a warning; analysis sources stay", async () => {
  let discarded = null;
  const result = await runAutoStems({ ...base, uploadedParts: new Set(), separate: fakeSeparate(["drums", "bass"]),
    save: async (stem) => { if (stem.part === "bass") throw new Error("storage_quota_exceeded"); return { part: stem.part }; },
    discard: async (list) => { discarded = list; } });
  assert.equal(result.sources.length, 2);
  assert.equal(result.stored, null);
  assert.deepEqual(discarded.map((s) => s.part), ["drums"]);
  assert.match(result.warnings[0], /保存に失敗.*storage_quota_exceeded/);
});

test("a separation failure is a warning, never a throw, and temp files are cleaned", async () => {
  const before = fakeSeparate.cleaned;
  const failing = await runAutoStems({ ...base, uploadedParts: new Set(), separate: async () => { throw new Error("demucs_not_installed"); } });
  assert.deepEqual(failing.sources, []);
  assert.equal(failing.summary, null);
  assert.match(failing.warnings[0], /自動ステム分離に失敗.*demucs_not_installed/);
  await runAutoStems({ ...base, uploadedParts: new Set(), separate: fakeSeparate(["drums"]) });
  assert.equal(fakeSeparate.cleaned, before + 1);
});
