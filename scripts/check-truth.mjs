// [役割] 実音源（WAV）の拍子区間を、利用者が耳で確認した正解と突き合わせる手動回帰チェック（音源はリポジトリに入れない）
import { decodeAudioEnvelope } from "../server/audio-envelope.mjs";
import { analyzeRhythmSources } from "../server/rhythm-analysis.mjs";
import { decodeAudioPcm, CHORD_SAMPLE_RATE } from "../server/chord-candidates.mjs";
import { analyzeMeterAndTempo } from "../server/meter-analysis.mjs";

// 正解は利用者の聴取による（2026-12 時点）。青い春・美しい鰭は正解未確認なので入れない。
const TRUTH = {
  "24時": {
    // 1:55.969〜2:06.339 は 7 拍×4 小節（検出器内では 7/8 の2小節ずつ）。その前後に 7 拍の小節が出てはいけない。
    sevenBeat: { startSec: 1.0 * 60 + 55.969, endSec: 2 * 60 + 6.339 },
    // 1:47〜1:52 は拍子変更なし（4/4 のまま）。
    noChangeWindow: { fromSec: 60 + 47, toSec: 60 + 52 },
    toleranceSec: 0.01,
  },
};
const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;
const BANDS = [["main", null], ["band_high", "highpass=f=5000,highpass=f=5000"], ["band_low", "lowpass=f=120,lowpass=f=120"]];

async function analyze(file) {
  const srcs = [];
  for (const [label, filter] of BANDS) srcs.push({ label, ...(await decodeAudioEnvelope(file, { sampleRate: 48000, frameSamples: 480, fineHopSamples: 24, maxSeconds: 900, ...(filter ? { filter } : {}) })) });
  const r = analyzeRhythmSources(srcs, srcs[0].durationSec, { sampleRate: 48000 });
  const pcm = await decodeAudioPcm(file, { sampleRate: CHORD_SAMPLE_RATE });
  return analyzeMeterAndTempo(pcm, CHORD_SAMPLE_RATE, r, srcs[0].durationSec);
}

const failures = [];
for (const file of process.argv.slice(2)) {
  const name = file.split("/").pop().replace(/_原曲.*$/, "").replace(/\.\w+$/, "");
  const truth = TRUTH[name];
  if (!truth) { console.log(`skip ${name}（正解データなし）`); continue; }
  const m = await analyze(file);
  const segs = m.meterMap.segments;
  console.log(`${name}: ${segs.map((s) => `${fmt(s.startSec)} ${s.numerator}/${s.denominator}×${s.bars}`).join(" | ")}`);
  const sevens = segs.filter((s) => s.numerator === 7 && s.startSec >= truth.noChangeWindow.fromSec - 10);
  const first = sevens[0];
  const lastEnd = sevens.length ? Math.max(...sevens.map((s) => s.startSec + s.bars * (s.barSec ?? 0))) : null;
  const tol = truth.toleranceSec;
  if (!first || Math.abs(first.startSec - truth.sevenBeat.startSec) > tol) failures.push(`${name}: 7拍区間の開始 ${first ? fmt(first.startSec) : "なし"} ≠ ${fmt(truth.sevenBeat.startSec)}`);
  const after = segs.find((s) => s.startSec >= truth.sevenBeat.endSec - tol && s.startSec <= truth.sevenBeat.endSec + tol);
  if (!after || after.numerator !== 4) failures.push(`${name}: ${fmt(truth.sevenBeat.endSec)} で 4/4 に戻っていない`);
  const stray = segs.filter((s) => s.startSec >= truth.noChangeWindow.fromSec && s.startSec < truth.noChangeWindow.toSec);
  if (stray.length) failures.push(`${name}: ${fmt(truth.noChangeWindow.fromSec)}〜${fmt(truth.noChangeWindow.toSec)} に不要な拍子変更 ${stray.map((s) => `${fmt(s.startSec)} ${s.numerator}/${s.denominator}`).join(", ")}`);
}
if (failures.length) { console.log("\nNG:\n- " + failures.join("\n- ")); process.exit(1); }
console.log("\nOK");
