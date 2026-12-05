// [役割] つなぎ目の通しテスト：合成曲 → サーバーの解析 → 約束の形チェック → 画面側の読み取り → クリック用の拍、まで1本でつながるか
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderSong, encodeWav16Mono } from "../tools/synth-song.mjs";
import { decodeAudioEnvelope } from "../audio-envelope.mjs";
import { analyzeRhythmSources } from "../rhythm-analysis.mjs";
import { decodeAudioPcm, CHORD_SAMPLE_RATE } from "../chord-candidates.mjs";
import { analyzeMeterAndTempo } from "../meter-analysis.mjs";
import { ALLOWED_METERS, checkAutoStem, checkMeterMap, checkPublicSong, checkRhythm, checkTempoTimeline } from "../contracts.mjs";
import { publicSong } from "../store.mjs";
import { loadClient } from "./support/load-client.mjs";

async function analyzeSynthetic(plan) {
  const song = renderSong(plan, { sampleRate: 48000, seed: 3 });
  const wav = join(mkdtempSync(join(tmpdir(), "pulseroom-contract-")), "song.wav");
  writeFileSync(wav, encodeWav16Mono(song.pcm, 48000));
  const env = await decodeAudioEnvelope(wav, { sampleRate: 48000, frameSamples: 480, fineHopSamples: 24, maxSeconds: 900 });
  const rhythm = analyzeRhythmSources([{ label: "main", ...env }], song.durationSec, { sampleRate: 48000 });
  const pcm = await decodeAudioPcm(wav, { sampleRate: CHORD_SAMPLE_RATE });
  const meter = analyzeMeterAndTempo(pcm, CHORD_SAMPLE_RATE, rhythm, song.durationSec);
  // worker.mjs attaches these two to song.rhythm exactly like this
  rhythm.meterMap = meter?.meterMap ?? null;
  rhythm.tempoTimeline = meter?.tempoTimeline ?? null;
  return { rhythm, durationSec: song.durationSec, truth: song.truth };
}

test("server → contract → client: a 4/4 song with a 7/8 pair", async () => {
  const { rhythm, durationSec } = await analyzeSynthetic({ sections: [
    { meter: "4/4", bpm: 150, bars: 6, eighthHats: true }, { meter: "7/8", bpm: 150, bars: 2, eighthHats: true }, { meter: "4/4", bpm: 150, bars: 6, eighthHats: true },
  ] });
  assert.deepEqual(checkRhythm(rhythm, durationSec), []);
  assert.ok(rhythm.meterMap.segments.length >= 1);

  // the screen reads the same object (normalizeServerRhythm) and turns it into timetable rows
  const { normalizeServerRhythm, createDemoAnalysis } = await loadClient("src/lib/rhythm.ts");
  const { timelineFromAnalysis, activeTimeline, timelineBeats } = await loadClient("src/lib/timeline.ts");
  const fallback = createDemoAnalysis();
  const client = normalizeServerRhythm(rhythm, fallback, durationSec);
  assert.equal(client.meterMap.segments.length, rhythm.meterMap.segments.length);
  assert.equal(client.tempoTimeline.length, rhythm.tempoTimeline.length);
  const rows = timelineFromAnalysis(client);
  assert.equal(rows.meterRows.length, rhythm.meterMap.segments.length);
  assert.equal(rows.firstDownbeatSec, rhythm.meterMap.firstDownbeatSec);

  // a hand-corrected table wins and becomes click beats inside the song
  const manual = { meterRows: [{ startSec: 0, numerator: 4, denominator: 4 }], tempoRows: [{ startSec: 0, bpm: 150, bpmEnd: null }], firstDownbeatSec: rows.firstDownbeatSec };
  const active = activeTimeline(manual, rows);
  assert.equal(active.manual, true);
  const beats = timelineBeats(active, durationSec, 48000);
  assert.ok(beats.length > 20);
  assert.ok(beats.every((b, i) => b.timeSec >= 0 && b.timeSec <= durationSec && (i === 0 || b.timeSec > beats[i - 1].timeSec)));
  assert.ok(beats.every((b) => b.beatInBar >= 0 && b.beatInBar < 4));
  assert.ok(Math.abs(beats[1].timeSec - beats[0].timeSec - 0.4) < 1e-9, "150 BPM = 0.4 s per beat");
});

test("contract checks catch broken joints", () => {
  assert.match(checkMeterMap({ status: "candidate", pulseUnit: 8, firstDownbeatSec: 0, segments: [{ startSec: 0, endSec: 2, numerator: 4, denominator: 4, bars: 1, startBar: 1 }, { startSec: 2.5, endSec: 3, numerator: 4, denominator: 4, bars: 1, startBar: 2 }] }, 10).join(), /つながっていない/);
  assert.match(checkMeterMap({ status: "candidate", pulseUnit: 8, firstDownbeatSec: 0, segments: [{ startSec: 0, endSec: 2, numerator: 8, denominator: 8, bars: 1, startBar: 1 }] }, 10).join(), /許可リスト外/);
  assert.match(checkTempoTimeline([{ startSec: 0, endSec: 5, bpm: 900, bpmEnd: null }], 10).join(), /20〜400/);
  assert.deepEqual(checkTempoTimeline(null, 10), []);
  assert.match(checkRhythm({ tempo: { bpm: 120 }, phaseOffsetSec: 0, beatGrid: { beats: [{ timeSec: 1 }, { timeSec: 0.5 }] }, tenSecondWindows: [] }).join(), /時刻が増えていく/);
  assert.match(checkAutoStem({ kind: "auto_stem", id: "a", name: "auto-drums.m4a", part: "drums", storageKey: "k", model: "htdemucs", sourceAssetId: "m", createdAt: "t", mimeType: "audio/ogg", bytes: 1 }).join(), /audio\/mp4/);
});

test("the browser never receives storage keys, separated stems included", () => {
  const song = { id: "s", assets: [{ id: "a", storageKey: "x" }], stems: [{ id: "b", storageKey: "y" }], autoStems: [{ id: "c", storageKey: "z", kind: "auto_stem" }] };
  assert.deepEqual(checkPublicSong(publicSong(song)), []);
  assert.equal(checkPublicSong(song).length, 1);
});

test("one meter list everywhere: server contract = editor options ⊇ every automatic result", async () => {
  const { METER_OPTIONS } = await loadClient("src/lib/meters.ts");
  assert.deepEqual([...METER_OPTIONS], [...ALLOWED_METERS]);
  const { barMeter } = await import("../meter-analysis.mjs");
  for (const length of [2, 4, 5, 6, 7, 8, 9, 10, 12]) {
    for (const strongOnThrees of [true, false]) {
      const m = barMeter(length, (p) => (strongOnThrees ? (p % 3 === 0 ? 1 : 0) : (p % 2 === 0 ? 1 : 0)));
      assert.ok(ALLOWED_METERS.includes(`${m.numerator}/${m.denominator}`), `${length} eighths → ${m.numerator}/${m.denominator}`);
    }
  }
});

test("separated-stem URLs: a new separation replaces the old one, uploads are kept", async () => {
  const { replaceAutoStemUrls } = await loadClient("src/lib/song-sync.ts");
  const prev = { drums: "old-drums", other: "old-other", bass: "upload-bass" };
  // new main audio, separation gave drums only; "other" must not keep playing the old song
  assert.deepEqual(replaceAutoStemUrls(prev, { drums: "new-drums" }, ["drums", "other"], ["bass"]), { drums: "new-drums", bass: "upload-bass" });
  // separation failed this time: old separated parts go, the upload stays
  assert.deepEqual(replaceAutoStemUrls(prev, {}, ["drums", "other"], ["bass"]), { bass: "upload-bass" });
  // the user uploaded a part that used to be separated: the upload wins and is not dropped
  assert.deepEqual(replaceAutoStemUrls({ drums: "upload-drums" }, {}, ["drums"], ["drums"]), { drums: "upload-drums" });
});


test("synthetic analysis bars and click-grid bar heads stay aligned across rounded meter boundaries", async () => {
  const { rhythm, durationSec } = await analyzeSynthetic({ sections: [
    { meter: "4/4", bpm: 162.010069, bars: 6, eighthHats: true },
    { meter: "7/8", bpm: 162.010069, bars: 2, eighthHats: true },
    { meter: "4/4", bpm: 162.010069, bars: 6, eighthHats: true },
  ] });
  assert.ok(Array.isArray(rhythm.meterMap?.bars) && rhythm.meterMap.bars.length > 0,
    "server analysis must expose its per-bar boundaries");

  const { normalizeServerRhythm, createDemoAnalysis } = await loadClient("src/lib/rhythm.ts");
  const { timelineFromAnalysis, activeTimeline, timelineBeats } = await loadClient("src/lib/timeline.ts");
  const client = normalizeServerRhythm(rhythm, createDemoAnalysis(), durationSec);
  const rows = timelineFromAnalysis(client);
  const active = activeTimeline(null, rows);
  const gridHeads = timelineBeats(active, durationSec, 48000)
    .filter((beat) => beat.beatInBar === 0)
    .map((beat) => beat.timeSec);
  const analysisHeads = rhythm.meterMap.bars.map((bar) => bar.startSec);

  assert.equal(gridHeads.length, analysisHeads.length,
    "the click grid must not invent or omit analysis bars");
  for (let index = 0; index < analysisHeads.length; index += 1) {
    const differenceSec = Math.abs(gridHeads[index] - analysisHeads[index]);
    assert.ok(differenceSec <= 1e-5,
      `bar ${index + 1}: grid=${gridHeads[index]}s, analysis=${analysisHeads[index]}s, difference=${(differenceSec * 1000).toFixed(6)}ms`);
  }
});
