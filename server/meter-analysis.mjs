// [役割] 拍子タイムテーブルとテンポタイムテーブルを作る（8分音符の拍の列 → 小節の頭らしさ → 拍子の推定）
//
// Odd meters break a quarter-note grid (a 7/8 bar is 3.5 quarters), but the eighth-note
// pulse runs straight through, so meters are found on an eighth-note grid: the bar lengths
// in eighths that best explain where the accents (kick, chord change) fall.
import { fitPulseGrid } from "./beat-timing.mjs";
import { pulseAccents } from "./beat-features.mjs";
import { estimateMeterMap } from "./meter-map.mjs";
import { trackPulses } from "./pulse-tracker.mjs";
import { median } from "./stats.mjs";

const round6 = (v) => Number(v.toFixed(6));


/** Median distance (s) from onsets to their nearest pulse, counting onsets within 20% of a pulse. */
function fitError(pulseTimes, onsetTimes) {
  const distances = [];
  let j = 0;
  for (const t of onsetTimes) {
    while (j < pulseTimes.length - 1 && pulseTimes[j + 1] <= t) j += 1;
    const candidates = [pulseTimes[j], pulseTimes[j + 1]].filter((p) => p !== undefined);
    const period = (pulseTimes[Math.min(j + 1, pulseTimes.length - 1)] - pulseTimes[Math.max(0, j)]) || 1;
    const d = Math.min(...candidates.map((p) => Math.abs(p - t)));
    if (d <= 0.2 * period) distances.push(d);
  }
  return distances.length ? median(distances) : Infinity;
}

/**
 * Inside each constant-tempo piece, follow gradual tempo change (accelerando / ritardando)
 * with the pulse tracker; keep the tracker's pulses only where they fit the onsets better.
 */
export function followGradualTempo(grid, onsetTimes, durationSec) {
  const pulses = [];
  grid.segments.forEach((seg, index) => {
    const end = index === grid.segments.length - 1 ? durationSec : seg.endSec;
    const inPiece = grid.pulses.filter((p) => p.timeSec >= seg.startSec - 1e-6 && (index === grid.segments.length - 1 ? p.timeSec <= end + 1e-9 : p.timeSec < end - 1e-6));
    if (inPiece.length < 16) { for (const p of inPiece) pulses.push(p); return; }
    const onsets = onsetTimes.filter((t) => t >= seg.startSec - 0.05 && t <= end + 0.05).map((timeSec) => ({ timeSec }));
    const tracked = trackPulses(onsets, { initialPeriodSec: 60 / inPiece[0].bpm, initialPhaseSec: inPiece[0].timeSec, durationSec: index === grid.segments.length - 1 ? end : end - 1e-6 })
      .map((p) => ({ timeSec: p.timeSec, bpm: p.bpm }));
    const pieceOnsets = onsets.map((o) => o.timeSec);
    // A tracker that ran away (far more or fewer pulses than the piece holds) is ignored.
    const plausible = tracked.length >= inPiece.length * 0.8 && tracked.length <= inPiece.length * 1.25;
    const better = plausible && fitError(tracked.map((p) => p.timeSec), pieceOnsets) < fitError(inPiece.map((p) => p.timeSec), pieceOnsets) * 0.8;
    for (const p of better ? tracked : inPiece) pulses.push(p);
  });
  return pulses;
}

/**
 * Tempo timetable rows from per-pulse tempo: a row grows while a straight line through its
 * BPM values stays within `toleranceBpm`; flat rows have bpmEnd = null, ramps keep both ends.
 */
export function tempoRows(pulses, durationSec, toleranceBpm = 0.3) {
  const rows = [];
  let start = 0;
  const lineFit = (from, to) => {
    const xs = [], ys = [];
    for (let i = from; i <= to; i += 1) { xs.push(pulses[i].timeSec); ys.push(pulses[i].bpm); }
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < xs.length; i += 1) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
    const slope = sxx > 0 ? sxy / sxx : 0;
    const worst = Math.max(...ys.map((y, i) => Math.abs(y - (my + slope * (xs[i] - mx)))));
    return { at: (t) => my + slope * (t - mx), worst };
  };
  while (start < pulses.length) {
    let end = Math.min(pulses.length - 1, start + 3);
    while (end + 1 < pulses.length && lineFit(start, end + 1).worst <= toleranceBpm) end += 1;
    const fit = lineFit(start, end);
    const rowEnd = end + 1 < pulses.length ? pulses[end + 1].timeSec : durationSec;
    const bpm = fit.at(pulses[start].timeSec) / 2;
    const bpmEnd = fit.at(pulses[end].timeSec) / 2;
    rows.push({ startSec: pulses[start].timeSec, endSec: rowEnd, bpm, bpmEnd: Math.abs(bpmEnd - bpm) < 0.05 ? null : bpmEnd });
    start = end + 1;
  }
  // A row shorter than a beat or two is the hand-over at a tempo step, not a tempo of its own:
  // give its time to the row before it.
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const span = rows[i].endSec - rows[i].startSec;
    if (span < 4 * (60 / (rows[i].bpm * 2))) { rows[i - 1].endSec = rows[i].endSec; rows.splice(i, 1); }
  }
  // Neighbouring flat rows at the same tempo (split by noise) are one row.
  const merged = [];
  for (const row of rows) {
    const last = merged[merged.length - 1];
    if (last && last.bpmEnd === null && row.bpmEnd === null && Math.abs(last.bpm - row.bpm) < toleranceBpm / 2) last.endSec = row.endSec;
    else merged.push({ ...row });
  }
  return merged.map((row) => ({ startSec: round6(row.startSec), endSec: round6(row.endSec), bpm: round6(row.bpm), bpmEnd: row.bpmEnd === null ? null : round6(row.bpmEnd) }));
}

/**
 * Meter of one bar from its length in eighths. 6 and 12 eighths can be counted in twos
 * (3/4, 6/4) or threes (6/8, 12/8): decided per bar from where the onsets fall —
 * on positions 2 and 4 (quarter-note feel) or on position 3 (dotted-quarter feel).
 */
export function barMeter(lengthInEighths, onsetAt) {
  const L = lengthInEighths;
  if (L === 6 || L === 12) {
    const twos = [2, 4, 8, 10].filter((p) => p < L).map(onsetAt);
    const threes = [3, 9].filter((p) => p < L).map(onsetAt);
    const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
    return mean(threes) > mean(twos) ? { numerator: L, denominator: 8 } : { numerator: L / 2, denominator: 4 };
  }
  return L % 2 === 0 ? { numerator: L / 2, denominator: 4 } : { numerator: L, denominator: 8 };
}

/** Consecutive bars with the same meter → timetable rows. */
export function meterSegments(bars) {
  const segments = [];
  bars.forEach((bar, index) => {
    const last = segments[segments.length - 1];
    if (last && last.numerator === bar.numerator && last.denominator === bar.denominator) {
      last.bars += 1;
      last.endSec = bar.endSec;
    } else {
      segments.push({ startSec: bar.startSec, endSec: bar.endSec, numerator: bar.numerator, denominator: bar.denominator, bars: 1, startBar: index + 1 });
    }
  });
  return segments;
}

/** A tuning knob from the environment; a missing or non-numeric value falls back (a NaN here would silently break the meter search). */
function numberEnv(name, fallback) {
  // `process` does not exist in a browser Web Worker: there the defaults apply.
  const raw = typeof process !== "undefined" && process.env ? process.env[name] : undefined;
  const value = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(value) ? value : fallback;
}

const OFFBEAT_PENALTY = numberEnv("PULSEROOM_OFFBEAT_PENALTY", 1.0);
// How much "the accents repeat one bar later" counts (see periodSimilarity in meter-map.mjs).
const REPEAT_WEIGHT = numberEnv("PULSEROOM_REPEAT_WEIGHT", 0.75);

/** The eighth-pulse parity (0 or 1) where most of the song's bar lines fall, weighted by bar length. */
export function downbeatParity(bars) {
  const votes = [0, 0];
  for (const b of bars ?? []) votes[b.startIndex % 2] += b.length;
  if (votes[0] + votes[1] === 0) return null;
  return votes[0] >= votes[1] ? 0 : 1;
}

/**
 * In a song whose home bar is 8 eighths (4/4), two 2/4 bars in a row are almost always one 4/4
 * bar whose downbeat accent was no stronger than its beat 3; join such pairs. A single 2/4
 * between 4/4 bars is kept (that is a real short bar).
 */
export function joinHalfBars(bars) {
  const cover = new Map();
  for (const b of bars) cover.set(b.length, (cover.get(b.length) ?? 0) + b.length);
  const home = [...cover.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (home !== 8) return bars;
  const out = [];
  for (let i = 0; i < bars.length; i += 1) {
    const b = bars[i];
    const next = bars[i + 1];
    if (b.length === 4 && next?.length === 4) {
      out.push({ ...b, length: 8, endSec: next.endSec });
      i += 1;
    } else out.push(b);
  }
  return out;
}


/**
 * Bar meters. 6- and 12-eighth bars (3/4 vs 6/8, 6/4 vs 12/8) have the same length, so the label is voted
 * over each whole run of such bars instead of bar by bar (a per-bar vote flips back and forth and shows
 * up as fake meter changes). Short trailing stragglers after a long steady section (the fade or ring-out at
 * the end of a song) take the meter of that section.
 */
export function labelBars(rawBars, accents, durationSec) {
  const onsetAt = (b, p) => accents[b.startIndex + p]?.onset ?? 0;
  const labels = rawBars.map((b) => barMeter(b.length, (p) => onsetAt(b, p)));
  for (let i = 0; i < rawBars.length; ) {
    const L = rawBars[i].length;
    let j = i;
    while (j < rawBars.length && rawBars[j].length === L) j += 1;
    if (L === 6 || L === 12) {
      let eighths = 0;
      for (let k = i; k < j; k += 1) eighths += labels[k].denominator === 8 ? 1 : -1;
      const label = eighths > 0 ? { numerator: L, denominator: 8 } : { numerator: L / 2, denominator: 4 };
      for (let k = i; k < j; k += 1) labels[k] = label;
    }
    i = j;
  }
  // trailing stragglers: at most 2 bars at the end, different from a section of 8+ bars before them
  const n = labels.length;
  const key = (l) => `${l.numerator}/${l.denominator}`;
  for (let tail = 1; tail <= 2 && n - tail > 8; tail += 1) {
    const head = labels[n - tail - 1];
    let run = 0;
    for (let k = n - tail - 1; k >= 0 && key(labels[k]) === key(head); k -= 1) run += 1;
    const tailDiffers = labels.slice(n - tail).some((l) => key(l) !== key(head));
    if (run >= 8 && tailDiffers) for (let k = n - tail; k < n; k += 1) labels[k] = head;
  }
  return rawBars.map((b, i) => ({ startSec: round6(b.startSec), endSec: round6(Math.min(b.endSec, durationSec)), pulses: b.length, numerator: labels[i].numerator, denominator: labels[i].denominator }));
}

/**
 * pcm: mono Float32Array; rhythm: song.rhythm from analyzeRhythmSources.
 * Returns { meterMap, tempoTimeline } (both candidates for review) or null.
 */
export function analyzeMeterAndTempo(pcm, sampleRate, rhythm, durationSec) {
  const beatBpm = Number(rhythm?.tempo?.bpm);
  const anchorTimes = rhythm?.timing?.anchorOnsets ?? [];
  if (!(beatBpm > 0) || anchorTimes.length < 8 || !(durationSec > 0)) return null;
  // The beat chosen by rhythm-analysis (chooseBeatLevel) is the quarter note; eighths are its halves.
  const subdivision = 2;
  const tempoSegments = rhythm.tempoMap?.isVariable ? rhythm.tempoMap.segments : [];
  const grid = fitPulseGrid(anchorTimes.map((timeSec) => ({ timeSec })), { bpm: beatBpm, offsetSec: rhythm.phaseOffsetSec ?? 0, segments: tempoSegments }, durationSec, subdivision);
  if (!grid || grid.pulses.length < 8) return null;
  const pulses = followGradualTempo(grid, anchorTimes, durationSec);
  const accents = pulseAccents(pcm, sampleRate, pulses.map((p) => p.timeSec));
  const accentPulses = accents.map((a) => ({ timeSec: a.timeSec, accent: a.accent }));
  // Pass 1 finds where most bars start (which eighth parity carries the downbeats);
  // pass 2 charges bars that start on the other parity, so a stray 5/8 cannot shift the rest.
  const firstPass = estimateMeterMap(accentPulses, { pulseUnit: 8 });
  const meter = estimateMeterMap(accentPulses, { pulseUnit: 8, beatParity: downbeatParity(firstPass.bars), offbeatPenalty: OFFBEAT_PENALTY, repeatWeight: REPEAT_WEIGHT });
  meter.bars = joinHalfBars(meter.bars);
  const bars = labelBars(meter.bars, accents, durationSec);
  return {
    meterMap: {
      status: "candidate",
      pulseUnit: 8,
      subdivision,
      firstDownbeatSec: meter.firstDownbeatIndex >= 0 ? round6(pulses[meter.firstDownbeatIndex].timeSec) : null,
      segments: meterSegments(bars),
      bars,
    },
    tempoTimeline: tempoRows(pulses, durationSec),
  };
}
