// [役割] ステム音源を本体の再生位置に合わせ続けるための補正量を決める（純粋関数）
/** Above this a stem jumps to the main position; below it the playback rate is nudged. */
export const STEM_SEEK_THRESHOLD_SEC = 0.05;
/** Drift we leave alone (one 128-sample render quantum at 44.1 kHz is ~3 ms). */
export const STEM_DEADBAND_SEC = 0.006;
/** The largest rate nudge: ±3% is not heard as a pitch change on short corrections. */
export const STEM_MAX_RATE_NUDGE = 0.03;

/**
 * How to correct a stem that is `driftSec` ahead (+) or behind (−) the main audio while the
 * main plays at `tempo`. Small drifts are pulled in over about half a second by changing the
 * playback rate; large ones (after a seek or a stall) jump.
 */
export function stemCorrection(driftSec: number, tempo: number): { seekToMain: boolean; playbackRate: number } {
  if (!Number.isFinite(driftSec)) return { seekToMain: true, playbackRate: tempo };
  if (Math.abs(driftSec) > STEM_SEEK_THRESHOLD_SEC) return { seekToMain: true, playbackRate: tempo };
  if (Math.abs(driftSec) <= STEM_DEADBAND_SEC) return { seekToMain: false, playbackRate: tempo };
  const nudge = Math.max(-STEM_MAX_RATE_NUDGE, Math.min(STEM_MAX_RATE_NUDGE, driftSec * 2));
  return { seekToMain: false, playbackRate: tempo * (1 - nudge) };
}
