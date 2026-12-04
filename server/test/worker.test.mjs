import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverFile = fileURLToPath(new URL("../index.mjs", import.meta.url));
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const opts = { skip: haveFfmpeg ? false : "ffmpeg/ffprobe not installed" };
let child; let base; let dir; let tmp;

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const json = (res) => res.json();
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const patch = (path, body) => fetch(`${base}${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const upload = (songId, headers, body) => fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers, body });
async function newSong(title) { return (await json(await post("/api/songs", { title }))).song.id; }
async function waitJob(jobId, until, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { job } = await json(await fetch(`${base}/api/jobs/${jobId}`));
    if (until.includes(job.status)) return job;
    if (Date.now() > end) throw new Error(`job stuck in ${job.status}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
function makeWav(file, sampleRate, seconds) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=${sampleRate}:duration=${seconds}`, "-ac", "1", file]);
  assert.equal(r.status, 0, String(r.stderr));
}

before(async () => {
  if (!haveFfmpeg) return;
  dir = await mkdtemp(join(tmpdir(), "pulseroom-worker-"));
  tmp = await mkdtemp(join(tmpdir(), "pulseroom-wav-"));
  const port = await freePort();
  child = spawn(process.execPath, [serverFile], { env: { ...process.env, DATABASE_URL: "", MANUS_API_URL: "", MANUS_API_KEY: "", PULSEROOM_API_PORT: String(port), PULSEROOM_DATA_FILE: join(dir, "p.json"), PULSEROOM_ALLOWED_EMAILS: "", PULSEROOM_AUTH_SECRET: "" }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error("no start")), 10000); child.stdout.on("data", (d) => { if (String(d).includes("listening")) { clearTimeout(t); resolve(); } }); });
  base = `http://127.0.0.1:${port}`;
});
after(async () => { child?.kill(); if (dir) await rm(dir, { recursive: true, force: true }); if (tmp) await rm(tmp, { recursive: true, force: true }); });

test("metadata job: probes main + stem, keeps decimals, flags mismatches, does not fake rhythm analysis", opts, async () => {
  const songId = await newSong("meta");
  makeWav(join(tmp, "main.wav"), 44100, 2.5);
  makeWav(join(tmp, "bass.wav"), 48000, 3);
  await patch(`/api/songs/${songId}`, { confirmedStemParts: ["bass"], instrumentConfirmationStatus: "confirmed" });
  assert.equal((await upload(songId, { "content-type": "audio/wav", "x-file-name": "main.wav" }, await readFile(join(tmp, "main.wav")))).status, 201);
  assert.equal((await upload(songId, { "content-type": "audio/wav", "x-stem-part": "bass", "x-file-name": "bass.wav" }, await readFile(join(tmp, "bass.wav")))).status, 201);

  const created = await post(`/api/songs/${songId}/analysis`, {});
  assert.equal(created.status, 202);
  const { job } = await json(created);
  assert.equal(job.status, "queued");
  const done = await waitJob(job.id, ["succeeded", "failed"]);
  assert.equal(done.status, "succeeded", JSON.stringify(done));
  assert.equal(done.progress, 100);
  assert.equal(done.result.metadataOnly, true);
  assert.equal(done.result.featureEnvelope, true);
  assert.equal(done.result.rhythmCandidate, true);
  assert.ok(done.result.pending.includes("beat-grid"));

  const { song } = await json(await fetch(`${base}/api/songs/${songId}`));
  assert.equal(song.audioMeta.main.sampleRate, 44100);
  assert.equal(song.audioMeta.main.channels, 1);
  assert.equal(song.audioMeta.main.codec, "pcm_s16le");
  assert.ok(Math.abs(song.audioMeta.main.durationSec - 2.5) < 0.01);
  assert.ok(!Number.isInteger(song.audioMeta.main.durationSec) || song.audioMeta.main.durationSec === 2.5);
  assert.equal(song.audioMeta.stems.bass.sampleRate, 48000);
  assert.ok(Math.abs(song.audioMeta.stems.bass.durationDeltaSec - 0.5) < 0.01);
  assert.equal(song.audioMeta.warnings.length, 2, "duration + sample-rate mismatch warnings");
  assert.equal(song.audioFeatures.version, 1);
  assert.equal(song.audioFeatures.sources.main.frameSec, 0.1);
  assert.equal(song.audioFeatures.sources.bass.frameSec, 0.1);
  assert.ok(song.audioFeatures.sources.main.envelope.length >= 20);
  assert.ok(song.rhythm);
  assert.ok(["low_confidence", "insufficient_evidence"].includes(song.rhythm.quality.overall));
  assert.notEqual(song.rhythm.tempo.status, "succeeded", "100ms envelope must not claim final tempo analysis");
  assert.equal(done.result.chordCandidates, true);
  assert.ok(!done.result.pending.includes("auto-chords"));
  assert.equal(song.chordCandidates.status, "candidate", "chords are suggestions, never final");
  assert.equal(song.chordCandidates.sourceAssetId, song.assets[0].id);
  assert.ok(Array.isArray(song.chordCandidates.chords));
  assert.deepEqual(song.futureCodes ?? [], [], "user chord list is untouched");
  assert.equal(song.assets[0].storageKey, undefined);
});

test("PATCH cannot forge audioMeta", opts, async () => {
  const songId = await newSong("forge");
  await patch(`/api/songs/${songId}`, { audioMeta: { main: { sampleRate: 1 } } });
  const { song } = await json(await fetch(`${base}/api/songs/${songId}`));
  assert.equal(song.audioMeta, undefined);
});

test("analysis request without audio is rejected immediately with 409", opts, async () => {
  const songId = await newSong("empty");
  const response = await post(`/api/songs/${songId}/analysis`, {});
  assert.equal(response.status, 409);
  const body = await json(response);
  assert.equal(body.error, "no_audio_asset");
});

test("corrupt audio fails, can be retried via API, retry is rejected for non-failed jobs", opts, async () => {
  const songId = await newSong("corrupt");
  await upload(songId, { "content-type": "audio/wav", "x-file-name": "bad.wav" }, Buffer.from("this is not audio at all"));
  const { job } = await json(await post(`/api/songs/${songId}/analysis`, {}));
  const failed = await waitJob(job.id, ["failed", "succeeded"]);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "ffprobe_failed");
  const retry = await post(`/api/jobs/${job.id}/retry`);
  assert.equal(retry.status, 202);
  const again = await waitJob(job.id, ["failed", "succeeded"]);
  assert.equal(again.status, "failed");
  assert.equal(again.attempts, 1, "retry resets the attempt counter");
  // replace the broken file with a valid one → a new job now succeeds
  makeWav(join(tmp, "ok.wav"), 44100, 1);
  await upload(songId, { "content-type": "audio/wav", "x-file-name": "ok.wav" }, await readFile(join(tmp, "ok.wav")));
  const ok = await waitJob((await json(await post(`/api/songs/${songId}/analysis`, {}))).job.id, ["succeeded", "failed"]);
  assert.equal(ok.status, "succeeded");
  assert.equal((await post(`/api/jobs/${ok.id}/retry`)).status, 409);
  assert.equal((await post(`/api/jobs/nope/retry`)).status, 404);
});

test("a second request while a job is active reuses it", opts, async () => {
  const songId = await newSong("dup");
  makeWav(join(tmp, "dup.wav"), 44100, 1);
  await upload(songId, { "content-type": "audio/wav", "x-file-name": "dup.wav" }, await readFile(join(tmp, "dup.wav")));
  const [a, b] = await Promise.all([post(`/api/songs/${songId}/analysis`, {}), post(`/api/songs/${songId}/analysis`, {})]);
  const [ja, jb] = [(await json(a)).job, (await json(b)).job];
  assert.equal(ja.id, jb.id);
  await waitJob(ja.id, ["succeeded", "failed"]);
});

test("analysis jobs snapshot their input generation and reuse completed identical input", opts, async () => {
  const songId = await newSong("generation");
  makeWav(join(tmp, "generation.wav"), 44100, 1);
  const uploaded = await upload(songId, { "content-type": "audio/wav", "x-file-name": "generation.wav" }, await readFile(join(tmp, "generation.wav")));
  assert.equal(uploaded.status, 201);
  const first = await json(await post(`/api/songs/${songId}/analysis`, {}));
  assert.equal(first.job.analysisRevision, 1);
  assert.deepEqual(first.job.inputAssetIds, [(await uploaded.clone().json()).asset.id]);
  const done = await waitJob(first.job.id, ["succeeded", "failed"]);
  assert.equal(done.status, "succeeded", JSON.stringify(done));

  const repeated = await json(await post(`/api/songs/${songId}/analysis`, {}));
  assert.equal(repeated.reused, true);
  assert.equal(repeated.alreadyAnalyzed, true);
  assert.equal(repeated.job.id, first.job.id);

  makeWav(join(tmp, "generation-replaced.wav"), 44100, 1.2);
  const replacement = await upload(songId, { "content-type": "audio/wav", "x-file-name": "generation-replaced.wav" }, await readFile(join(tmp, "generation-replaced.wav")));
  assert.equal(replacement.status, 201);
  const next = await json(await post(`/api/songs/${songId}/analysis`, {}));
  assert.notEqual(next.job.id, first.job.id);
  assert.equal(next.job.analysisRevision, 2);
  assert.deepEqual(next.job.inputAssetIds, [(await replacement.clone().json()).asset.id]);
  const nextDone = await waitJob(next.job.id, ["succeeded", "failed"]);
  assert.equal(nextDone.status, "succeeded", JSON.stringify(nextDone));
});
