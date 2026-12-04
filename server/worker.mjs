// [役割] 解析ジョブを1件ずつ処理する（メタデータ → リズム解析 → コード候補）。HTTPの中では重い処理をしない
// Background job worker. Heavy audio work never runs inside an HTTP request:
// the API only creates a job, and this single-slot loop processes it.
// Current scope: ffprobe metadata and envelope-based provisional rhythm results for
// the main audio and confirmed stems. Onset evidence, final tempo confidence and
// stem separation are not implemented and remain explicitly non-final.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { decodeAudioEnvelope } from "./audio-envelope.mjs";
import { analysisInputAssetIds, analysisRevision, sameAnalysisInputs, selectAnalysisTargets } from "./analysis-inputs.mjs";
import { analyzeRhythmSources } from "./rhythm-analysis.mjs";
import { buildChordCandidates, CHORD_SAMPLE_RATE, decodeAudioPcm } from "./chord-candidates.mjs";
import { analyzeMeterAndTempo } from "./meter-analysis.mjs";
import { separateStems, stemSeparationConfig } from "./stem-separation.mjs";

const BAND_SOURCES = [["band_high", "highpass=f=5000,highpass=f=5000"], ["band_low", "lowpass=f=120,lowpass=f=120"]];

export const PENDING_STAGES = ["tempo-map", "beat-grid", "stem-separation", "forced-alignment", "realtime-follow"];

function downsampleEnvelope(envelope, factor = 10) {
  const result = [];
  for (let i = 0; i < envelope.length; i += factor) {
    const slice = envelope.slice(i, i + factor);
    if (!slice.length) break;
    const rms = Math.sqrt(slice.reduce((sum, f) => sum + f.rms * f.rms, 0) / slice.length);
    const peak = slice.reduce((max, f) => Math.max(max, f.peak), 0);
    result.push({ rms, peak, startSample: slice[0].startSample });
  }
  return result;
}

function fatal(code, detail) { const error = new Error(code); error.fatal = true; error.detail = detail; return error; }

function probe(ffprobePath, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobePath, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") { reject(fatal("ffprobe_not_found", "ffprobe が見つかりません。PULSEROOM_FFPROBE_PATH を設定してください")); return; }
        const retryable = Boolean(error.killed);
        const failure = new Error(retryable ? "ffprobe_timeout" : "ffprobe_failed");
        failure.fatal = !retryable;
        failure.detail = String(stderr || error.message).slice(0, 300);
        reject(failure);
        return;
      }
      try { resolve(JSON.parse(stdout)); } catch { reject(fatal("ffprobe_bad_output")); }
    });
  });
}

function summarize(raw) {
  const audio = (raw.streams ?? []).find((stream) => stream.codec_type === "audio");
  if (!audio) throw fatal("no_audio_stream", "音声ストリームが見つかりません");
  const duration = Number(raw.format?.duration ?? audio.duration);
  return {
    formatName: raw.format?.format_name ?? null,
    codec: audio.codec_name ?? null,
    sampleRate: Number(audio.sample_rate) || null,
    channels: audio.channels ?? null,
    channelLayout: audio.channel_layout ?? null,
    bitRate: Number(raw.format?.bit_rate) || null,
    durationSec: Number.isFinite(duration) ? duration : null,
  };
}

export function createWorker({ getStore, persistStore, storage, ffprobePath = "ffprobe", ffmpegPath = "ffmpeg", maxAttempts = 3, intervalMs = 5000, stemSeparation = stemSeparationConfig(), separate = separateStems }) {
  let running = false;
  const now = () => new Date().toISOString();

  async function removeStored(list) {
    for (const item of list ?? []) if (item?.storageKey) await storage.remove(item.storageKey).catch(() => undefined);
  }

  /** Encode each separated stem to AAC and save it; returns asset-like records (kind "auto_stem"). */
  async function storeAutoStems(song, main, separated) {
    const stored = [];
    try {
      for (const stem of separated.stems) {
        const id = randomUUID();
        const name = `auto-${stem.part}.m4a`;
        const encoded = join(separated.dir, `${id}.m4a`);
        await new Promise((resolve, reject) => {
          execFile(ffmpegPath, ["-v", "error", "-y", "-i", stem.path, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", encoded], { timeout: 10 * 60 * 1000 }, (error) => (error ? reject(new Error("stem_encode_failed")) : resolve()));
        });
        const storageKey = storage.keyFor(song.id, id, name);
        const { bytes } = await storage.put(storageKey, createReadStream(encoded), 200 * 1024 * 1024, "audio/mp4");
        stored.push({ id, name, kind: "auto_stem", part: stem.part, mimeType: "audio/mp4", bytes, storageKey, model: separated.model, sourceAssetId: main.id, createdAt: now() });
      }
      return stored;
    } catch (error) {
      await removeStored(stored);
      throw error;
    }
  }

  async function update(job, fields) { Object.assign(job, fields, { updatedAt: now() }); await persistStore(); }
  const alive = (job, song) => getStore().jobs.includes(job) && getStore().songs.includes(song) && job.status !== "superseded";

  async function processJob(job) {
    const song = getStore().songs.find((item) => item.id === job.songId);
    if (!song) { await update(job, { status: "failed", error: "song_not_found", finishedAt: now() }); return; }
    await update(job, { status: "running", stage: "metadata", progress: 5, attempts: job.attempts + 1, startedAt: now(), error: null });
    try {
      const targets = selectAnalysisTargets(song);
      const main = targets.find((target) => target.label === "main")?.asset;
      if (!main) throw fatal("no_audio_asset", "解析できる音源がアップロードされていません");
      const results = {};
      const materialized = new Map();
      const resolveLocalPath = async (storageKey) => {
        if (materialized.has(storageKey)) return materialized.get(storageKey).path;
        const handle = typeof storage.materialize === "function"
          ? await storage.materialize(storageKey)
          : { path: storage.absolutePath(storageKey), cleanup: async () => undefined };
        materialized.set(storageKey, handle);
        return handle.path;
      };
      for (const [index, target] of targets.entries()) {
        const localPath = await resolveLocalPath(target.asset.storageKey);
        results[target.label] = { assetId: target.asset.id, ...summarize(await probe(ffprobePath, localPath)) };
        if (!alive(job, song)) return;
        await update(job, { progress: Math.round(5 + (90 * (index + 1)) / targets.length) });
      }
      const warnings = [];
      const mainDuration = results.main.durationSec;
      const stems = {};
      for (const [label, meta] of Object.entries(results)) {
        if (label === "main") continue;
        const durationDeltaSec = meta.durationSec !== null && mainDuration !== null ? meta.durationSec - mainDuration : null;
        stems[label] = { ...meta, durationDeltaSec };
        if (durationDeltaSec !== null && Math.abs(durationDeltaSec) > 0.05) warnings.push(`ステム「${label}」の長さが全体ミックスと${durationDeltaSec.toFixed(3)}秒ずれています`);
        if (meta.sampleRate !== results.main.sampleRate) warnings.push(`ステム「${label}」のサンプルレート(${meta.sampleRate})が全体ミックス(${results.main.sampleRate})と異なります`);
      }
      await update(job, { stage: "features", progress: 92 });
      const featureSources = {};
      const fineRhythmSources = [];
      for (const target of targets) {
        const localPath = await resolveLocalPath(target.asset.storageKey);
        const decoded = await decodeAudioEnvelope(localPath, { ffmpegPath, sampleRate: 48_000, frameSamples: 480, fineHopSamples: 24, maxSeconds: 15 * 60 });
        fineRhythmSources.push({ label: target.label, envelope: decoded.envelope, frameSec: decoded.frameSec, fine: decoded.fine, fineHopSec: decoded.fineHopSec });
        if (target.label === "main") {
          // Band-split onsets of the mix: hi-hat/snare attacks (high) and kick (low) mark the
          // beat more cleanly than the full mix, which also carries vocals and pads.
          for (const [label, filter] of BAND_SOURCES) {
            const band = await decodeAudioEnvelope(localPath, { ffmpegPath, sampleRate: 48_000, frameSamples: 480, fineHopSamples: 24, maxSeconds: 15 * 60, filter });
            fineRhythmSources.push({ label, envelope: band.envelope, frameSec: band.frameSec, fine: band.fine, fineHopSec: band.fineHopSec });
          }
        }
        const coarse = downsampleEnvelope(decoded.envelope, 10);
        featureSources[target.label] = {
          assetId: target.asset.id,
          sampleRate: decoded.sampleRate,
          frameSamples: decoded.frameSamples * 10,
          frameSec: Number((decoded.frameSec * 10).toFixed(6)),
          sampleCount: decoded.sampleCount,
          durationSec: decoded.durationSec,
          envelope: coarse,
        };
      }
      // Automatic stems (optional): used for this analysis only, then deleted. A part the user
      // uploaded wins over its separated version. Failure is a warning, never a failed job.
      let autoStems = null;
      let storedAutoStems = null;
      if (stemSeparation) {
        await update(job, { stage: "stem-separation", progress: 93 });
        const startedAt = Date.now();
        let separated = null;
        try {
          separated = await separate(await resolveLocalPath(main.storageKey), stemSeparation);
          const uploaded = new Set(targets.map((target) => target.label));
          const used = [];
          for (const stem of separated.stems) {
            if (uploaded.has(stem.part)) continue;
            const decoded = await decodeAudioEnvelope(stem.path, { ffmpegPath, sampleRate: 48_000, frameSamples: 480, fineHopSamples: 24, maxSeconds: 15 * 60 });
            fineRhythmSources.push({ label: stem.part, envelope: decoded.envelope, frameSec: decoded.frameSec, fine: decoded.fine, fineHopSec: decoded.fineHopSec });
            used.push(stem.part);
          }
          autoStems = { model: separated.model, parts: used, seconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)) };
          // Keep every separated part for practice playback (AAC 128 kbps stereo, ~4 MB per 4 min).
          try {
            storedAutoStems = await storeAutoStems(song, main, separated);
          } catch (error) {
            warnings.push(`分離したステムの保存に失敗しました（${error instanceof Error ? error.message : "unknown_error"}）`);
          }
        } catch (error) {
          warnings.push(`自動ステム分離に失敗しました（${error instanceof Error ? error.message : "unknown_error"}）`);
        } finally {
          await separated?.cleanup?.();
        }
        if (!alive(job, song)) { await removeStored(storedAutoStems); return; }
      }
      const rhythm = analyzeRhythmSources(fineRhythmSources, results.main.durationSec, { sampleRate: results.main.sampleRate ?? 48_000 });
      // Chord candidates are optional: a failure here becomes a warning, never a failed job.
      let chordCandidates = null;
      try {
        await update(job, { stage: "auto-chords", progress: 96 });
        const pcm = await decodeAudioPcm(await resolveLocalPath(main.storageKey), { ffmpegPath, sampleRate: CHORD_SAMPLE_RATE, maxSeconds: 15 * 60 });
        chordCandidates = { sourceAssetId: main.id, ...buildChordCandidates(pcm, CHORD_SAMPLE_RATE, { beats: rhythm?.beatGrid?.beats ?? [], generatedAt: now() }) };
        // Meter and tempo timetables (candidates; the user can correct them in the app).
        try {
          const timetables = analyzeMeterAndTempo(pcm, CHORD_SAMPLE_RATE, rhythm, results.main.durationSec ?? 0);
          if (timetables) { rhythm.meterMap = timetables.meterMap; rhythm.tempoTimeline = timetables.tempoTimeline; }
        } catch (error) {
          warnings.push(`拍子・テンポの時間表の推定に失敗しました（${error instanceof Error ? error.message : "unknown_error"}）`);
        }
      } catch (error) {
        warnings.push(`コード候補の推定に失敗しました（${error instanceof Error ? error.message : "unknown_error"}）`);
      }
      if (!alive(job, song)) { await removeStored(storedAutoStems); return; }
      const currentRevision = analysisRevision(song);
      const currentInputAssetIds = analysisInputAssetIds(song);
      if (currentRevision !== job.analysisRevision || !sameAnalysisInputs(currentInputAssetIds, job.inputAssetIds)) {
        await removeStored(storedAutoStems);
        await update(job, { status: "superseded", error: "analysis_input_changed", finishedAt: now() });
        return;
      }
      if (storedAutoStems) {
        const previous = song.autoStems ?? [];
        song.autoStems = storedAutoStems;
        await persistStore();
        await removeStored(previous);
      }
      song.audioMeta = { sourceAssetId: main.id, probedAt: now(), main: results.main, stems, autoStems, warnings };
      song.audioFeatures = { version: 1, method: "ffmpeg-f32le-rms-peak", generatedAt: now(), sources: featureSources };
      song.rhythm = rhythm;
      song.chordCandidates = chordCandidates;
      song.updatedAt = now();
      await update(job, { status: "succeeded", progress: 100, finishedAt: now(), result: { metadataOnly: true, featureEnvelope: true, rhythmCandidate: true, chordCandidates: Boolean(chordCandidates), pending: stemSeparation ? PENDING_STAGES.filter((stage) => stage !== "stem-separation") : PENDING_STAGES, warnings } });
    } catch (error) {
      if (!getStore().jobs.includes(job) || job.status === "superseded") return;
      const code = error instanceof Error ? error.message : "unknown_error";
      const retryable = !(error && error.fatal) && job.attempts < maxAttempts;
      await update(job, { status: retryable ? "queued" : "failed", error: retryable ? null : code, errorDetail: retryable ? null : (error?.detail ?? null), finishedAt: retryable ? null : now() });
    }
  }

  async function runNext() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const job = getStore().jobs.find((item) => item.status === "queued");
        if (!job) break;
        await processJob(job);
      }
    } finally { running = false; }
  }

  const trigger = () => runNext().catch((error) => console.error("[worker]", error));
  setInterval(trigger, intervalMs).unref();
  return {
    kick() { setImmediate(trigger); },
    // A crash mid-job leaves "running" rows behind; put them back in the queue.
    async recover() {
      let changed = false;
      for (const job of getStore().jobs) if (job.status === "running") { job.status = "queued"; job.updatedAt = now(); changed = true; }
      if (changed) await persistStore();
    },
  };
}
