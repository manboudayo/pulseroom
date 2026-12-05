// [役割] 解析の確認用に、本物の曲に近い合成曲（ドラム・ベース・コード・歌のような音・演奏のゆらぎ）を作る（開発用の道具。音源は保存しない）
export const SR = 48_000;

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

/**
 * plan: [{ bars, beats }]  (beats = quarter beats per bar; 4 = 4/4, 7 = seven-beat bar, 3 = 3/4)
 * options: bpm, seed, jitterMs (timing sway σ), swing (0..0.3), vocal (true = off-grid melody), syncBass, fills, tempoRamp [{atBar, bpm}]
 * Returns { pcm, truth: { bars: [{ startSec, beats }], bpm } }
 */
export function synthSong(plan, options = {}) {
  const bpm0 = options.bpm ?? 120;
  const r = rng(options.seed ?? 1);
  const jit = (options.jitterMs ?? 4) / 1000;
  const swing = options.swing ?? 0;
  // timeline of bar starts
  const bars = [];
  let t = 1.0;
  let barIndex = 0;
  let bpm = bpm0;
  for (const part of plan) {
    for (let b = 0; b < part.bars; b += 1) {
      for (const step of options.tempoRamp ?? []) if (step.atBar === barIndex) bpm = step.bpm;
      bars.push({ startSec: t, beats: part.beats, bpm, index: barIndex });
      t += (part.beats * 60) / bpm;
      barIndex += 1;
    }
  }
  const total = t + 2;
  const pcm = new Float32Array(Math.ceil(total * SR));
  const add = (when, fn, len) => {
    const i0 = Math.max(0, Math.round(when * SR));
    const n = Math.min(Math.round(len * SR), pcm.length - i0);
    for (let k = 0; k < n; k += 1) pcm[i0 + k] += fn(k / SR);
  };
  const kick = (when, a = 0.9) => add(when, (x) => a * Math.sin(2 * Math.PI * (50 * x + 70 * (1 - Math.exp(-x * 30)) / 30)) * Math.exp(-x * 14), 0.25);
  const snare = (when, a = 0.55) => { const n = rng(Math.floor(when * 1000)); add(when, (x) => a * (0.6 * (n() * 2 - 1) + 0.4 * Math.sin(2 * Math.PI * 190 * x)) * Math.exp(-x * 22), 0.2); };
  const hat = (when, a = 0.18) => { const n = rng(Math.floor(when * 977)); let p = 0; add(when, (x) => { const w = n() * 2 - 1; const h = w - p; p = w; return a * h * Math.exp(-x * 60); }, 0.06); };
  const bass = (when, f, len, a = 0.5) => add(when, (x) => a * (Math.sin(2 * Math.PI * f * x) + 0.3 * Math.sin(4 * Math.PI * f * x)) * Math.min(1, x * 200) * Math.exp(-x * (3.5 / len)), len);
  const chord = (when, root, len, a = 0.13) => { for (const m of [0, 4, 7, 11]) { const f = root * 2 ** (m / 12) * 2; add(when, (x) => a * (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(6 * Math.PI * f * x)) * Math.min(1, x * 60) * Math.exp(-x * 1.4), len); } };
  const vocal = (when, f, len, a = 0.22) => add(when, (x) => a * (Math.sin(2 * Math.PI * f * x * (1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * x))) + 0.5 * Math.sin(4 * Math.PI * f * x) + 0.3 * Math.sin(6 * Math.PI * f * x)) * Math.min(1, x * 25) * Math.min(1, (len - x) * 20), len);
  const roots = [55, 65.4, 73.4, 49];
  const vr = rng((options.seed ?? 1) + 99);
  const kimes = new Map((options.kimes ?? []).map((k) => [k.bar, k]));
  for (const bar of bars) {
    const beatSec = 60 / bar.bpm;
    const kime = kimes.get(bar.index);
    const root = roots[Math.floor(bar.index / 2) % roots.length];
    const sway = () => gauss(r) * jit;
    const when = (beat) => bar.startSec + beat * beatSec + sway() + (beat % 1 >= 0.5 ? swing * beatSec : 0);
    const nb = bar.beats;
    if (kime) {
      // the whole band stops and hits together (a kime), possibly a little early/late
      for (const beat of kime.beats ?? [0]) {
        const at = bar.startSec + beat * beatSec + (kime.offsetMs ?? 0) / 1000;
        kick(at, 1.0); snare(at, 0.8); chord(at, roots[Math.floor(bar.index / 2) % roots.length], beatSec * 0.5, 0.3); bass(at, roots[0], beatSec * 0.5, 0.7);
      }
      continue;
    }
    // drums: kick on the bar head and mid-bar, snare on the backbeats; for odd bars the extra beat is a kick
    kick(when(0));
    for (let b = 1; b < nb; b += 1) {
      const backbeat = nb % 2 === 0 ? b % 2 === 1 : b === 1 || b === nb - 2 || b === nb - 1;
      if (backbeat) snare(when(b) + 0.008); else if (b === Math.floor(nb / 2)) kick(when(b), 0.7);
    }
    if (options.syncBass !== false) {
      // syncopated bass: head, "and" of 2, a pickup before the next bar
      bass(when(0), root, beatSec * 1.4);
      bass(when(1.5), root * 1.5, beatSec * 0.8, 0.4);
      bass(when(nb - 0.5), root, beatSec * 0.5, 0.35);
      if (nb >= 4) bass(when(2.5 + (bar.index % 2) * 0.5), root * 2, beatSec * 0.7, 0.3);
    } else bass(when(0), root, beatSec * 2);
    for (let h = 0; h < nb * 2; h += 1) hat(when(h / 2), h % 2 === 0 ? 0.2 : 0.12);
    // guitar/keys: chord at the bar head (every other bar) + an off-beat stab
    if (bar.index % 2 === 0) chord(when(0), root, beatSec * nb * 2);
    if (nb >= 4) chord(when(2.5), root * 1.5, beatSec * 0.5, 0.07);
    // fills before the end of each 4th bar
    if ((options.fills ?? true) && bar.index % 4 === 3) for (let f = 0; f < 4; f += 1) snare(when(nb - 1 + f / 4), 0.25 + f * 0.06);
    // vocal melody: its own rhythm, NOT locked to the bar (starts at odd positions)
    if (options.vocal !== false && bar.index % 8 >= 2) {
      let pos = vr() * 0.6;
      while (pos < nb - 0.3) {
        const len = (0.4 + vr() * 1.1) * beatSec;
        vocal(bar.startSec + pos * beatSec + sway(), 220 * 2 ** (Math.floor(vr() * 9) / 12), len);
        pos += len / beatSec + vr() * 0.5;
      }
    }
  }
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) peak = Math.max(peak, Math.abs(pcm[i]));
  if (peak > 0.95) for (let i = 0; i < pcm.length; i += 1) pcm[i] *= 0.95 / peak;
  return { pcm, truth: { bars: bars.map((b) => ({ startSec: b.startSec, beats: b.beats })), bpm: bpm0 } };
}
