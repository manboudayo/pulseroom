import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildChordCandidates, CHORD_SAMPLE_RATE, decodeAudioPcm } from "../chord-candidates.mjs";

const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

function triad(freqs, seconds, sampleRate = CHORD_SAMPLE_RATE) {
  const pcm = new Float32Array(Math.round(seconds * sampleRate));
  for (let i = 0; i < pcm.length; i += 1) {
    let v = 0;
    for (const f of freqs) v += Math.sin((2 * Math.PI * f * i) / sampleRate);
    pcm[i] = (0.25 * v) / freqs.length;
  }
  return pcm;
}
const concat = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

test("C major then A minor become two rounded candidates", () => {
  const pcm = concat(triad([261.63, 329.63, 392.0], 3), triad([220.0, 261.63, 329.63], 3));
  const result = buildChordCandidates(pcm, CHORD_SAMPLE_RATE, { generatedAt: "2026-12-04T00:00:00.000Z" });
  assert.equal(result.status, "candidate");
  assert.equal(result.beatAligned, false);
  assert.equal(result.generatedAt, "2026-12-04T00:00:00.000Z");
  const names = result.chords.map((c) => c.name);
  assert.ok(names.includes("C") && names.includes("Am"), names.join(","));
  for (const c of result.chords) {
    assert.ok(c.endSec > c.startSec);
    assert.equal(c.startSec, Number(c.startSec.toFixed(3)));
    assert.ok(c.confidence >= 0 && c.confidence <= 1);
  }
});

test("silence yields no candidates (N is dropped)", () => {
  const result = buildChordCandidates(new Float32Array(CHORD_SAMPLE_RATE * 2), CHORD_SAMPLE_RATE);
  assert.deepEqual(result.chords, []);
});

test("beats are used only when at least two valid times exist", () => {
  const pcm = triad([261.63, 329.63, 392.0], 4);
  assert.equal(buildChordCandidates(pcm, CHORD_SAMPLE_RATE, { beats: [{ timeSec: 0 }, { timeSec: 0.5 }, { timeSec: 1 }] }).beatAligned, true);
  assert.equal(buildChordCandidates(pcm, CHORD_SAMPLE_RATE, { beats: [{ timeSec: "x" }] }).beatAligned, false);
});

test("ffmpeg decode returns mono PCM at the requested rate", { skip: haveFfmpeg ? false : "ffmpeg not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "chords-"));
  try {
    const file = join(dir, "a.wav");
    assert.equal(spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1", "-ac", "2", file]).status, 0);
    const pcm = await decodeAudioPcm(file, { sampleRate: CHORD_SAMPLE_RATE });
    assert.ok(pcm instanceof Float32Array);
    assert.ok(Math.abs(pcm.length - CHORD_SAMPLE_RATE) < 200, String(pcm.length));
    await assert.rejects(decodeAudioPcm(join(dir, "missing.wav")), /ffmpeg_failed/);
    await assert.rejects(decodeAudioPcm(file, { maxSeconds: 0.1 }), /decoded_audio_too_long/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
