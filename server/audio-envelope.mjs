// [役割] ffmpeg で音源をデコードし、10msごとのエネルギー列と0.5msごとの細かいエネルギー列を作る
import { spawn } from "node:child_process";

function numeric(value, fallback) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

/** Convert little-endian float32 mono PCM into RMS/peak energy frames. */
export function buildEnergyEnvelope(pcm, { sampleRate = 48_000, frameSamples = 480 } = {}) {
  const rate = Math.max(1, Math.floor(numeric(sampleRate, 48_000)));
  const size = Math.max(1, Math.floor(numeric(frameSamples, 480)));
  const bytes = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm ?? []);
  const sampleCount = Math.floor(bytes.length / 4);
  const envelope = [];
  for (let start = 0; start + size <= sampleCount; start += size) {
    let sumSquares = 0;
    let peak = 0;
    for (let index = 0; index < size; index += 1) {
      const value = Math.max(-1, Math.min(1, bytes.readFloatLE((start + index) * 4)));
      sumSquares += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    envelope.push({
      rms: Math.sqrt(sumSquares / size),
      peak,
      startSample: start,
      startSec: Number((start / rate).toFixed(9)),
    });
  }
  return { sampleRate: rate, frameSamples: size, frameSec: size / rate, sampleCount, durationSec: sampleCount / rate, envelope };
}

/** Decode an audio asset with ffmpeg without blocking the HTTP request. */
export function decodeAudioEnvelope(file, options = {}) {
  const ffmpegPath = options.ffmpegPath ?? "ffmpeg";
  const sampleRate = Math.max(1, Math.floor(numeric(options.sampleRate, 48_000)));
  const frameSamples = Math.max(1, Math.floor(numeric(options.frameSamples, 480)));
  const maxSeconds = Math.max(1, numeric(options.maxSeconds, 15 * 60));
  const maxBytes = Math.ceil(maxSeconds * sampleRate * 4);
  const maxSamples = Math.floor(maxSeconds * sampleRate);
  const timeoutMs = Math.max(1_000, Math.floor(numeric(options.timeoutMs, 120_000)));
  // Optional fine energy series (sum of squares per `fineHopSamples`) used to place onsets
  // with sub-millisecond precision. Stored in a growable Float32Array, not objects.
  const fineHopSamples = Math.max(0, Math.floor(numeric(options.fineHopSamples, 0)));
  let fine = fineHopSamples > 0 ? new Float32Array(Math.min(1 << 16, Math.ceil(maxSamples / fineHopSamples) + 1)) : null;
  let fineCount = 0;
  let fineSum = 0;
  let fineFill = 0;

  return new Promise((resolve, reject) => {
    // Optional ffmpeg audio filter (e.g. "highpass=f=5000") to measure one frequency band.
    const filterArgs = typeof options.filter === "string" && /^[a-z0-9=,.:_ -]+$/i.test(options.filter) ? ["-af", options.filter] : [];
    const child = spawn(ffmpegPath, ["-v", "error", "-i", file, ...filterArgs, "-f", "f32le", "-ac", "1", "-ar", String(sampleRate), "pipe:1"], { stdio: ["ignore", "pipe", "pipe"] });
    const envelope = [];
    let carry = Buffer.alloc(0);
    let total = 0;
    let sampleCount = 0;
    let frameCount = 0;
    let sumSquares = 0;
    let peak = 0;
    let stderr = "";
    let settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { child.kill("SIGKILL"); const error = new Error("ffmpeg_timeout"); error.retryable = true; finish(error); }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes || sampleCount >= maxSamples) {
        child.kill("SIGKILL");
        const error = new Error("decoded_audio_too_long");
        error.fatal = true;
        finish(error);
        return;
      }
      const bytes = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const completeBytes = bytes.length - (bytes.length % 4);
      for (let offset = 0; offset < completeBytes; offset += 4) {
        if (sampleCount >= maxSamples) {
          child.kill("SIGKILL");
          const error = new Error("decoded_audio_too_long");
          error.fatal = true;
          finish(error);
          return;
        }
        const value = Math.max(-1, Math.min(1, bytes.readFloatLE(offset)));
        sumSquares += value * value;
        peak = Math.max(peak, Math.abs(value));
        sampleCount += 1;
        frameCount += 1;
        if (fine) {
          fineSum += value * value;
          fineFill += 1;
          if (fineFill === fineHopSamples) {
            if (fineCount === fine.length) { const grown = new Float32Array(fine.length * 2); grown.set(fine); fine = grown; }
            fine[fineCount] = fineSum;
            fineCount += 1;
            fineSum = 0;
            fineFill = 0;
          }
        }
        if (frameCount === frameSamples) {
          const startSample = sampleCount - frameSamples;
          envelope.push({ rms: Math.sqrt(sumSquares / frameSamples), peak, startSample, startSec: Number((startSample / sampleRate).toFixed(9)) });
          frameCount = 0;
          sumSquares = 0;
          peak = 0;
        }
      }
      carry = completeBytes === bytes.length ? Buffer.alloc(0) : Buffer.from(bytes.subarray(completeBytes));
    });
    child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-500); });
    child.on("error", (error) => { error.code = error.code === "ENOENT" ? "ffmpeg_not_found" : error.code; finish(error); });
    child.on("close", (code, signal) => {
      if (settled) return;
      if (code !== 0) {
        const error = new Error(signal ? "ffmpeg_killed" : "ffmpeg_failed");
        error.fatal = !signal;
        error.detail = stderr;
        finish(error);
        return;
      }
      if (carry.length !== 0) {
        const error = new Error("ffmpeg_bad_pcm_alignment");
        error.fatal = true;
        finish(error);
        return;
      }
      const fineResult = fine ? { fine: fine.slice(0, fineCount), fineHopSec: fineHopSamples / sampleRate } : {};
      finish(null, { sampleRate, frameSamples, frameSec: frameSamples / sampleRate, sampleCount, durationSec: sampleCount / sampleRate, envelope, ...fineResult });
    });
  });
}
