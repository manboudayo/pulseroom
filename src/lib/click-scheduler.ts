// [役割] クリック予約の計算（先読み範囲・時計の補間・再生位置の平滑化・カウントインの計画）
// Look-ahead click scheduling: decide which beats to hand to the AudioContext ahead of time.
// Pure functions with no imports so they can be unit-tested with plain `node --test`.
// The hook (usePlayback) calls planClicks every ~25 ms and starts each returned click at
// its AudioContext time, so a busy main thread or React re-render cannot delay a click
// that has already been scheduled.

export interface ClickBeat {
  timeSec: number;
  beatInBar: number;
}

export interface PlannedClick {
  index: number;
  contextTime: number;
  accent: boolean;
}

export interface PlanOptions {
  /** Current song position in seconds (audio element time or demo clock). */
  positionSec: number;
  /** AudioContext.currentTime read at the same moment as positionSec. */
  contextNow: number;
  /** Playback rate (tempo multiplier). Song seconds advance `rate` times faster than context seconds. */
  rate: number;
  /** How far ahead to schedule, in context seconds. */
  lookaheadSec: number;
  /** Beat indexes already handed to the AudioContext in this run. Mutated: planned indexes are added. */
  scheduled: Set<number>;
  /** A beat this far behind the position is still played (immediately) instead of skipped. */
  graceSec?: number;
}

/** Index of the first beat with timeSec >= t (beats sorted by time). */
export function firstBeatAtOrAfter(beats: ClickBeat[], t: number): number {
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (beats[mid].timeSec < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Beats inside the look-ahead window that are not scheduled yet, mapped to AudioContext time. */
export function planClicks(beats: ClickBeat[], options: PlanOptions): PlannedClick[] {
  const { positionSec, contextNow, lookaheadSec, scheduled } = options;
  const rate = options.rate > 0 && Number.isFinite(options.rate) ? options.rate : 1;
  const graceSec = options.graceSec ?? 0.02;
  if (!Number.isFinite(positionSec) || !Number.isFinite(contextNow) || !(lookaheadSec > 0)) return [];
  const windowEndSec = positionSec + lookaheadSec * rate;
  const planned: PlannedClick[] = [];
  for (let index = firstBeatAtOrAfter(beats, positionSec - graceSec); index < beats.length; index += 1) {
    const beat = beats[index];
    if (beat.timeSec >= windowEndSec) break;
    if (scheduled.has(index)) continue;
    scheduled.add(index);
    planned.push({
      index,
      contextTime: contextNow + Math.max(0, beat.timeSec - positionSec) / rate,
      accent: beat.beatInBar === 0,
    });
  }
  return planned;
}

/**
 * True when the song position did not advance as the context clock predicts:
 * a seek, a loop jump back, or the audio stalling while buffering. The caller then
 * cancels clicks that have not sounded yet and plans again from the new position.
 */
export function isDiscontinuous(
  previous: { positionSec: number; contextNow: number } | null,
  positionSec: number,
  contextNow: number,
  rate: number,
  toleranceSec = 0.08,
): boolean {
  if (!previous) return false;
  const expected = previous.positionSec + (contextNow - previous.contextNow) * (rate > 0 ? rate : 1);
  return Math.abs(positionSec - expected) > toleranceSec;
}

/**
 * AudioContext.currentTime advances in render-buffer steps (8.7–11.6 ms measured in Chrome),
 * so reading it at an arbitrary moment can be ~10 ms stale. getOutputTimestamp() pairs a
 * context time with a performance.now() time; interpolating from it gives the context time
 * at this exact moment (measured jitter: 0.06 ms median, 0.35 ms max).
 */
export function smoothContextTime(
  timestamp: { contextTime?: number; performanceTime?: number } | null | undefined,
  performanceNowMs: number,
  fallbackSec: number,
): number {
  const contextTime = timestamp?.contextTime;
  const performanceTime = timestamp?.performanceTime;
  if (!Number.isFinite(contextTime) || !Number.isFinite(performanceTime) || !(performanceTime! > 0)) return fallbackSec;
  const value = contextTime! + (performanceNowMs - performanceTime!) / 1000;
  return Number.isFinite(value) ? value : fallbackSec;
}

/**
 * Song position as a straight line in context time: position = intercept + rate * contextTime.
 * The intercept is a trimmed mean (middle half) of the last ~1 s of readings: it averages
 * the remaining sub-millisecond noise away, ignores the odd outlier, and does not lag
 * because the line's slope (the playback rate) is known exactly. Reset it after any jump.
 */
export class PositionEstimator {
  private intercepts: number[] = [];
  private readonly size: number;

  constructor(size = 40) {
    this.size = size;
  }

  reset(): void {
    this.intercepts = [];
  }

  update(positionSec: number, contextNow: number, rate: number): number {
    this.intercepts.push(positionSec - contextNow * rate);
    if (this.intercepts.length > this.size) this.intercepts.shift();
    const sorted = [...this.intercepts].sort((a, b) => a - b);
    const cut = Math.floor(sorted.length / 4);
    const middle = sorted.slice(cut, sorted.length - cut);
    const intercept = middle.reduce((sum, v) => sum + v, 0) / middle.length;
    return intercept + contextNow * rate;
  }
}

/** Beat spacing (song seconds) around index i of a sorted grid, or null if there is no neighbour. */
export function beatIntervalAt(beats: ClickBeat[], index: number): number | null {
  if (beats.length < 2) return null;
  const i = Math.max(0, Math.min(beats.length - 2, index));
  const d = beats[i + 1].timeSec - beats[i].timeSec;
  return d > 0 ? d : null;
}

export interface CountInPlan {
  /** Count-in clicks on the AudioContext (output) timeline. */
  clicks: { at: number; accent: boolean }[];
  /** The song's next beat, which lands exactly one interval after the last count-in click. */
  firstBeat: { index: number; at: number; accent: boolean } | null;
  /** When the song position must be at `positionSec` for that to happen. */
  playAt: number;
}

/**
 * Count-in that flows into the song: clicks spaced by the beat interval at the start
 * position, and a playback start time chosen so the song's next beat arrives one interval
 * after the last count-in click. Accents follow the bar position of the beats it stands in for.
 */
export function planCountIn(options: {
  beats: ClickBeat[];
  positionSec: number;
  rate: number;
  count: number;
  now: number;
  fallbackIntervalSec: number;
  beatsPerBar: number;
  leadInSec?: number;
}): CountInPlan {
  const { beats, positionSec, count, now } = options;
  const rate = options.rate > 0 ? options.rate : 1;
  const perBar = Math.max(1, Math.floor(options.beatsPerBar));
  const index = firstBeatAtOrAfter(beats, positionSec);
  const songInterval = beatIntervalAt(beats, index) ?? options.fallbackIntervalSec;
  const interval = songInterval / rate;
  const next = beats[index];
  // Without a beat ahead, start the song right after the count-in.
  const lead = next ? (next.timeSec - positionSec) / rate : 0;
  const firstClick = now + (options.leadInSec ?? 0.1);
  const nextBeatInBar = next ? next.beatInBar : 0;
  const clicks = Array.from({ length: Math.max(0, count) }, (_, k) => ({
    at: firstClick + k * interval,
    accent: ((((nextBeatInBar - (count - k)) % perBar) + perBar) % perBar) === 0,
  }));
  const firstBeatAt = firstClick + count * interval;
  return {
    clicks,
    firstBeat: next ? { index, at: firstBeatAt, accent: next.beatInBar === 0 } : null,
    playAt: Math.max(now + 0.02, firstBeatAt - lead),
  };
}
