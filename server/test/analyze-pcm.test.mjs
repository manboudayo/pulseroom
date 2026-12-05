// PCM 解析の入口：結果の形・進み具合・取り消し・入力チェック・Worker 窓口のメッセージ
import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYSIS_SAMPLE_RATE, AnalysisCancelled, analyzeAudioPcm } from "../analyze-pcm.mjs";
import { createAnalysisHandler } from "../analysis-worker-entry.mjs";

const RATE = ANALYSIS_SAMPLE_RATE;
// 120 BPM, 4/4: a kick on every beat (louder on the downbeat), 24 seconds
function drumLoop(seconds = 24, bpm = 120) {
  const pcm = new Float32Array(Math.floor(seconds * RATE));
  const beat = 60 / bpm;
  for (let n = 0; n * beat < seconds - 0.2; n += 1) {
    const start = Math.floor(n * beat * RATE);
    const amp = n % 4 === 0 ? 0.9 : 0.5;
    for (let k = 0; k < 2400; k += 1) pcm[start + k] += amp * Math.sin(2 * Math.PI * 70 * k / RATE) * Math.exp(-k / 600);
  }
  return pcm;
}

test("a steady 120 BPM loop gives about 120 BPM, a meter map and rising progress", () => {
  const events = [];
  const out = analyzeAudioPcm(drumLoop(), RATE, { onProgress: (e) => events.push(e) });
  assert.ok(Math.abs(out.durationSec - 24) < 0.01);
  assert.ok(Math.abs(Number(out.rhythm.tempo.bpm) - 120) < 1, `bpm ${out.rhythm.tempo.bpm}`);
  assert.ok(out.rhythm.meterMap?.segments?.length >= 1, JSON.stringify(out.warnings));
  assert.ok(out.rhythm.tempoTimeline?.length >= 1);
  assert.equal(events.at(-1).percent, 100);
  assert.deepEqual(events.map((e) => e.percent), [...events.map((e) => e.percent)].sort((a, b) => a - b));
});

test("cancelling between steps throws AnalysisCancelled", () => {
  let polls = 0;
  assert.throws(() => analyzeAudioPcm(drumLoop(10), RATE, { shouldCancel: () => ++polls > 2 }), AnalysisCancelled);
});

test("wrong sample rate and empty input are refused, not analysed wrongly", () => {
  assert.throws(() => analyzeAudioPcm(drumLoop(2), 44_100), /sample_rate_must_be_48000/);
  assert.throws(() => analyzeAudioPcm(new Float32Array(0), RATE), /pcm_required/);
  assert.throws(() => analyzeAudioPcm([1, 2, 3], RATE), /pcm_required/);
});

test("the worker handler reports progress and a result, an error, and a cancel", () => {
  const sent = [];
  const handle = createAnalysisHandler((m) => sent.push(m));
  handle({ data: { type: "analyze", id: 1, pcm: drumLoop(10), sampleRate: RATE } });
  assert.ok(sent.some((m) => m.type === "progress" && m.id === 1));
  assert.equal(sent.at(-1).type, "result");
  handle({ data: { type: "analyze", id: 2, pcm: drumLoop(2), sampleRate: 22_050 } });
  assert.deepEqual(sent.at(-1), { type: "error", id: 2, message: "sample_rate_must_be_48000" });
  handle({ type: "cancel", id: 3 });
  handle({ type: "analyze", id: 3, pcm: drumLoop(2), sampleRate: RATE });
  assert.equal(sent.at(-1).type, "cancelled");
});

test("the analysis entry runs in a browser Worker: no Node-only imports, and every `process` use is guarded", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const { dirname, join, resolve } = await import("node:path");
  const { LOW_SAMPLE_RATE } = await import("../analyze-pcm.mjs");
  const { CHORD_SAMPLE_RATE } = await import("../chord-candidates.mjs");
  assert.equal(LOW_SAMPLE_RATE, CHORD_SAMPLE_RATE);
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    assert.ok(!/from\s+["']node:|require\(|import\(\s*["']node:/.test(text), `${file} imports a Node-only module`);
    assert.ok(!/\bBuffer\b/.test(text), `${file} uses Buffer`);
    for (const m of text.matchAll(/\bprocess\./g)) {
      const around = text.slice(Math.max(0, m.index - 120), m.index);
      assert.ok(/typeof process !== "undefined"/.test(around), `${file}: unguarded process use near "${text.slice(m.index, m.index + 30)}"`);
    }
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) {
      const next = join(dirname(file), m[1]);
      if (existsSync(next)) visit(next);
    }
  };
  visit(resolve(import.meta.dirname, "../analysis-worker-entry.mjs"));
  assert.ok(seen.size >= 10);
});
