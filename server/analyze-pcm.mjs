// [役割] デコード済みの音（PCM）から、リズム・拍子・テンポの解析結果を作る入口（Node でもブラウザの Web Worker でも同じ結果）
import { analysisSourcesFromPcm, resamplePcm } from "./pcm-bands.mjs";
import { analyzeRhythmSources } from "./rhythm-analysis.mjs";
import { analyzeMeterAndTempo } from "./meter-analysis.mjs";

/** The sample rate the analysis was tuned on; the browser must decode to this rate. */
export const ANALYSIS_SAMPLE_RATE = 48_000;
/** The low rate the meter/tempo step works at (= CHORD_SAMPLE_RATE in chord-candidates.mjs; a test keeps them equal). chord-candidates.mjs is not imported here: it pulls in Node-only modules. */
export const LOW_SAMPLE_RATE = 11_025;
export const MAX_ANALYSIS_SECONDS = 15 * 60;

export class AnalysisCancelled extends Error {
  constructor() {
    super("analysis_cancelled");
    this.name = "AnalysisCancelled";
  }
}

/**
 * pcm: mono Float32Array decoded at exactly ANALYSIS_SAMPLE_RATE.
 * options.onProgress({ stage, percent }) is called between the steps (percent only goes up).
 * options.shouldCancel() is polled between the steps; true throws AnalysisCancelled.
 * (A step itself is one long synchronous call, so a Worker host that must stop *now* terminates the Worker.)
 *
 * Returns { durationSec, sampleRate, rhythm, warnings }. rhythm.meterMap / rhythm.tempoTimeline are
 * the same candidates the server worker stores; they are missing (with a warning) if that step fails.
 */
export function analyzeAudioPcm(pcm, sampleRate, options = {}) {
  if (!(pcm instanceof Float32Array) || pcm.length === 0) throw new Error("pcm_required");
  if (sampleRate !== ANALYSIS_SAMPLE_RATE) throw new Error(`sample_rate_must_be_${ANALYSIS_SAMPLE_RATE}`);
  const durationSec = pcm.length / sampleRate;
  if (durationSec > MAX_ANALYSIS_SECONDS) throw new Error("audio_too_long");
  const warnings = [];
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
  let last = 0;
  const step = (stage, percent) => {
    if (typeof options.shouldCancel === "function" && options.shouldCancel()) throw new AnalysisCancelled();
    last = Math.max(last, percent);
    onProgress({ stage, percent: last });
  };

  step("bands", 5);
  const sources = analysisSourcesFromPcm(pcm, { sampleRate });
  step("rhythm", 40);
  const rhythm = analyzeRhythmSources(sources, durationSec, { sampleRate });
  step("resample", 70);
  const low = resamplePcm(pcm, sampleRate, LOW_SAMPLE_RATE);
  step("meter", 80);
  try {
    const timetables = analyzeMeterAndTempo(low, LOW_SAMPLE_RATE, rhythm, durationSec);
    if (timetables) {
      rhythm.meterMap = timetables.meterMap;
      rhythm.tempoTimeline = timetables.tempoTimeline;
    } else warnings.push("拍子・テンポの時間表を作れるだけの拍が見つかりませんでした");
  } catch (error) {
    warnings.push(`拍子・テンポの時間表の推定に失敗しました（${error instanceof Error ? error.message : "unknown_error"}）`);
  }
  step("done", 100);
  return { durationSec, sampleRate, rhythm, warnings };
}
