// [役割] 解析ジョブ用：メイン音源をデコードしてコード候補（未確定）を作る
// Chord candidates for the analysis job: decode the main mix to low-rate mono PCM
// with ffmpeg, then run the chroma/Viterbi estimator in chord-estimation.mjs.
// The result is stored as song.chordCandidates and shown as suggestions the user
// adopts one by one; it never overwrites the user's own chord list (futureCodes).
import { spawn } from "node:child_process";
import { estimateChords } from "./chord-estimation.mjs";

export const CHORD_SAMPLE_RATE = 11_025;

/** Decode an audio file to mono float32 PCM (Float32Array) without blocking the event loop. */
export function decodeAudioPcm(file, { ffmpegPath = "ffmpeg", sampleRate = CHORD_SAMPLE_RATE, maxSeconds = 15 * 60, timeoutMs = 120_000 } = {}) {
  const maxBytes = Math.ceil(maxSeconds * sampleRate * 4);
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ["-v", "error", "-i", file, "-f", "f32le", "-ac", "1", "-ar", String(sampleRate), "pipe:1"], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let total = 0;
    let stderr = "";
    let settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(new Error("ffmpeg_timeout")); }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) { child.kill("SIGKILL"); finish(new Error("decoded_audio_too_long")); return; }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-500); });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) { const error = new Error("ffmpeg_failed"); error.detail = stderr; finish(error); return; }
      const bytes = Buffer.concat(chunks, total);
      const pcm = new Float32Array(Math.floor(bytes.length / 4));
      for (let i = 0; i < pcm.length; i += 1) pcm[i] = bytes.readFloatLE(i * 4);
      finish(null, pcm);
    });
  });
}

const round = (value, digits) => Number(value.toFixed(digits));

/** Turn PCM + optional beat grid into the stored chordCandidates record. */
export function buildChordCandidates(pcm, sampleRate, { beats = [], generatedAt = new Date().toISOString() } = {}) {
  const beatTimes = Array.isArray(beats) ? beats.map((beat) => Number(beat?.timeSec)).filter(Number.isFinite) : [];
  const chords = estimateChords(pcm, sampleRate, beatTimes.length >= 2 ? { beats: beatTimes } : {})
    .filter((chord) => chord.name !== "N" && chord.endSec > chord.startSec)
    .map((chord) => ({ name: chord.name, startSec: round(chord.startSec, 3), endSec: round(chord.endSec, 3), confidence: round(chord.confidence, 3) }));
  return {
    version: 1,
    status: "candidate",
    method: "chroma-templates-viterbi",
    sampleRate,
    beatAligned: beatTimes.length >= 2,
    generatedAt,
    chords,
  };
}
