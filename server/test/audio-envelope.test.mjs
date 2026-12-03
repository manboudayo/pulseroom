import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { buildEnergyEnvelope, decodeAudioEnvelope } from "../audio-envelope.mjs";

const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const opts = { skip: haveFfmpeg ? false : "ffmpeg not installed" };

test("float32 PCM envelope preserves sample positions and fractional seconds", () => {
  const pcm = Buffer.alloc(2 * 4);
  pcm.writeFloatLE(1, 0);
  pcm.writeFloatLE(-0.5, 4);
  const result = buildEnergyEnvelope(pcm, { sampleRate: 8, frameSamples: 2 });
  assert.equal(result.sampleCount, 2);
  assert.equal(result.durationSec, 0.25);
  assert.equal(result.envelope.length, 1);
  assert.equal(result.envelope[0].startSample, 0);
  assert.equal(result.envelope[0].startSec, 0);
  assert.ok(Math.abs(result.envelope[0].rms - Math.sqrt(0.625)) < 1e-9);
  assert.equal(result.envelope[0].peak, 1);
});

test("ffmpeg decoder returns mono 48kHz energy frames", opts, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-envelope-"));
  const file = join(dir, "tone.wav");
  try {
    const created = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.25", file]);
    assert.equal(created.status, 0);
    const result = await decodeAudioEnvelope(file, { sampleRate: 48_000, frameSamples: 480, maxSeconds: 1 });
    assert.equal(result.sampleRate, 48_000);
    assert.equal(result.frameSamples, 480);
    assert.ok(result.envelope.length >= 24);
    assert.ok(result.durationSec > 0.24 && result.durationSec < 0.26);
    assert.ok(result.envelope.every((frame) => frame.rms > 0 && frame.peak > 0));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ffmpeg decoder preserves float32 samples across arbitrary stdout chunk boundaries", { skip: process.platform === "win32" ? "Unix shebang fixture is not portable on Windows" : false }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-envelope-chunks-"));
  const fake = join(dir, "fake-ffmpeg");
  const script = `#!${process.env.SHELL || "/bin/sh"}\nexec ${process.execPath} -e 'const b=Buffer.alloc(16); [1,-0.5,0.25,-0.25].forEach((v,i)=>b.writeFloatLE(v,i*4)); process.stdout.write(b.subarray(0,3)); setTimeout(()=>process.stdout.write(b.subarray(3,11)), 2); setTimeout(()=>process.stdout.write(b.subarray(11)), 4);'\n`;
  try {
    await writeFile(fake, script, "utf8");
    await chmod(fake, 0o755);
    const result = await decodeAudioEnvelope("unused", { ffmpegPath: fake, sampleRate: 8, frameSamples: 2, maxSeconds: 1 });
    assert.equal(result.sampleCount, 4);
    assert.equal(result.envelope.length, 2);
    assert.ok(Math.abs(result.envelope[0].rms - Math.sqrt(0.625)) < 1e-9);
    assert.equal(result.envelope[1].peak, 0.25);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
