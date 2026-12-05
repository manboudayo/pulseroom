// [役割] 合成曲の一式を解析にかけ、拍子の余計な変更・BPM・小節の頭の合い方を一覧にする（精度を見直すときの物差し）
import { synthSong, SR } from "./synth-song.mjs";
import { analyzeAudioPcm } from "../server/analyze-pcm.mjs";

const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
const CASES = {
  "4/4 straight 120": { plan: [{ bars: 96, beats: 4 }], opt: { bpm: 120, seed: 1 } },
  "4/4 straight 172 (fast, syncopated)": { plan: [{ bars: 120, beats: 4 }], opt: { bpm: 172, seed: 2 } },
  "4/4 slow 78 swing": { plan: [{ bars: 64, beats: 4 }], opt: { bpm: 78, seed: 3, swing: 0.12 } },
  "4/4 loose band (jitter 14ms)": { plan: [{ bars: 96, beats: 4 }], opt: { bpm: 140, seed: 4, jitterMs: 14 } },
  "4/4 no vocal, no fills": { plan: [{ bars: 96, beats: 4 }], opt: { bpm: 128, seed: 5, vocal: false, fills: false } },
  "3/4 waltz": { plan: [{ bars: 96, beats: 3 }], opt: { bpm: 132, seed: 6 } },
  "4/4 -> 7-beat x4 -> 4/4": { plan: [{ bars: 40, beats: 4 }, { bars: 4, beats: 7 }, { bars: 40, beats: 4 }], opt: { bpm: 162, seed: 7 } },
  "4/4 with one 3/4 bar": { plan: [{ bars: 40, beats: 4 }, { bars: 1, beats: 3 }, { bars: 40, beats: 4 }], opt: { bpm: 150, seed: 8 } },
  "4/4 tempo step 120->132": { plan: [{ bars: 90, beats: 4 }], opt: { bpm: 120, seed: 9, tempoRamp: [{ atBar: 45, bpm: 132 }] } },
};

const only = process.argv[2];
let bad = 0;
for (const [name, c] of Object.entries(CASES)) {
  if (only && !name.includes(only)) continue;
  const { pcm, truth } = synthSong(c.plan, c.opt);
  const t0 = Date.now();
  const out = analyzeAudioPcm(pcm, SR);
  const segs = out.rhythm.meterMap?.segments ?? [];
  const truthChanges = truth.bars.filter((b, i) => i > 0 && b.beats !== truth.bars[i - 1].beats).length;
  const extra = Math.max(0, segs.length - 1 - truthChanges);
  const bpm = Number(out.rhythm.tempo?.bpm);
  const bpmErr = Math.abs(bpm - truth.bpm);
  // bar-head agreement: each truth bar head should have a detected bar head within 25 ms
  const heads = (out.rhythm.meterMap?.bars ?? []).map((b) => b.startSec);
  const hit = truth.bars.filter((tb) => heads.some((h) => Math.abs(h - tb.startSec) < 0.025)).length;
  const pct = ((hit / truth.bars.length) * 100).toFixed(0);
  const ok = extra === 0;
  if (!ok) bad += 1;
  console.log(`${ok ? "OK " : "NG "} ${name.padEnd(38)} bpm ${bpm.toFixed(2)} (true ${truth.bpm}${c.opt.tempoRamp ? "→" + c.opt.tempoRamp[0].bpm : ""}) rows ${segs.length} (true ${truthChanges + 1}) extra ${extra}  barheads ${pct}%  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!ok) console.log("    " + segs.map((s) => `${fmt(s.startSec)} ${s.numerator}/${s.denominator}×${s.bars}`).join(" | "));
}
console.log(bad ? `\n${bad} case(s) with extra meter changes` : "\nall clean");
