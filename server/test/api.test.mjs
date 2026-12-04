import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverFile = fileURLToPath(new URL("../index.mjs", import.meta.url));
const EMAIL = "owner@example.com";
const CODE = "test-login-code-123";
const ORIGIN = "https://pulseroom.example.com";

let child; let base; let dataDir; let token; let songId;

async function freePort() {
  return new Promise((resolve) => { const s = createServer(); s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}
async function startServer(env) {
  const port = await freePort();
  const proc = spawn(process.execPath, [serverFile], { env: { ...process.env, DATABASE_URL: "", MANUS_API_URL: "", MANUS_API_KEY: "", PULSEROOM_API_PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server did not start")), 10000);
    proc.stdout.on("data", (d) => { if (String(d).includes("listening")) { clearTimeout(timer); resolve(); } });
    proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code})`)); });
  });
  return { proc, base: `http://127.0.0.1:${port}` };
}
const auth = (extra = {}) => ({ authorization: `Bearer ${token}`, ...extra });
const json = (res) => res.json();

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pulseroom-test-"));
  ({ proc: child, base } = await startServer({
    PULSEROOM_DATA_FILE: join(dataDir, "pulseroom.json"),
    PULSEROOM_ALLOWED_EMAILS: EMAIL,
    PULSEROOM_AUTH_SECRET: "a".repeat(40),
    PULSEROOM_DEV_LOGIN_CODE: CODE,
    PULSEROOM_ALLOWED_ORIGINS: ORIGIN,
    PULSEROOM_MAX_UPLOAD_BYTES: String(1024 * 1024),
    PULSEROOM_MAX_SONG_BYTES: String(1536 * 1024),
    PULSEROOM_SIGNED_URL_TTL_SEC: "3600",
  }));
});
after(async () => { child?.kill(); await rm(dataDir, { recursive: true, force: true }); });

test("health is public", async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.equal((await json(res)).auth, "allowlist");
});

test("unauthenticated data API returns 401", async () => {
  for (const [method, path] of [["GET", "/api/songs"], ["POST", "/api/songs"], ["GET", "/api/jobs/x"], ["DELETE", "/api/songs/x"]]) {
    const res = await fetch(`${base}${path}`, { method });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test("login: wrong code rejected, correct code returns token", async () => {
  const bad = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, code: "nope" }) });
  assert.equal(bad.status, 401);
  const good = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, code: CODE }) });
  assert.equal(good.status, 200);
  token = (await json(good)).token;
  assert.ok(token);
});

test("tampered bearer token is rejected", async () => {
  const res = await fetch(`${base}/api/songs`, { headers: { authorization: `Bearer ${token.slice(0, -2)}xx` } });
  assert.equal(res.status, 401);
});

test("CORS: preflight allows upload headers for the configured origin only", async () => {
  const ok = await fetch(`${base}/api/songs/x/assets`, { method: "OPTIONS", headers: { origin: ORIGIN } });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(ok.headers.get("access-control-allow-headers"), /x-file-name/);
  assert.match(ok.headers.get("access-control-allow-methods"), /DELETE/);
  const other = await fetch(`${base}/api/health`, { headers: { origin: "https://evil.example.com" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("create song, PATCH validates input and ignores server-owned fields", async () => {
  const created = await fetch(`${base}/api/songs`, { method: "POST", headers: auth({ "content-type": "application/json" }), body: JSON.stringify({ title: "テスト曲" }) });
  assert.equal(created.status, 201);
  songId = (await json(created)).song.id;
  const patch = (body) => fetch(`${base}/api/songs/${songId}`, { method: "PATCH", headers: auth({ "content-type": "application/json" }), body: JSON.stringify(body) });
  assert.equal((await patch({ title: 123 })).status, 400);
  assert.equal((await patch({ durationSec: -1 })).status, 400);
  assert.equal((await patch({ confirmedStemParts: ["../etc"] })).status, 400);
  const forged = await patch({ lyricsText: "歌詞", assets: [{ id: "evil", name: "x", kind: "audio", mimeType: "audio/wav", bytes: 1, storageKey: "../../../../etc/passwd" }] });
  assert.equal(forged.status, 200);
  const song = (await json(forged)).song;
  assert.equal(song.lyricsText, "歌詞");
  assert.deepEqual(song.assets, []);
  const url = await fetch(`${base}/api/songs/${songId}/assets/evil/url`, { headers: auth() });
  assert.equal(url.status, 404);
});

test("upload validation: bad kind, unconfirmed stem, empty body", async () => {
  const up = (headers, body) => fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth(headers), body });
  assert.equal((await up({ "x-asset-kind": "exe" }, Buffer.from("a"))).status, 400);
  const stem = await up({ "x-stem-part": "bass", "content-type": "audio/wav" }, Buffer.from("a"));
  assert.equal(stem.status, 400);
  assert.equal((await json(stem)).error, "stem_part_not_confirmed");
  assert.equal((await up({ "content-type": "audio/wav" }, Buffer.alloc(0))).status, 400);
});

let assetId; const payload = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));

test("upload audio, signed URL serves full body and Range", async () => {
  const up = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav", "x-file-name": "../../evil name.wav", "x-asset-kind": "audio" }), body: payload });
  assert.equal(up.status, 201);
  const { asset } = await json(up);
  assetId = asset.id;
  assert.equal(asset.bytes, payload.length);
  assert.equal(asset.storageKey, undefined, "storageKey must not leak");
  assert.ok(!asset.name.includes("/"));

  const signed = await json(await fetch(`${base}/api/songs/${songId}/assets/${assetId}/url`, { headers: auth() }));
  assert.match(signed.url, /\/api\/files\//);
  const full = await fetch(signed.url); // no Authorization header on purpose
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "audio/wav");
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), payload);

  const partial = await fetch(signed.url, { headers: { range: "bytes=10-19" } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), `bytes 10-19/${payload.length}`);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), payload.subarray(10, 20));
  const suffix = await fetch(signed.url, { headers: { range: "bytes=-5" } });
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), payload.subarray(payload.length - 5));
  const bad = await fetch(signed.url, { headers: { range: `bytes=${payload.length + 5}-` } });
  assert.equal(bad.status, 416);
  const head = await fetch(signed.url, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(payload.length));
});

test("signed URL: tampered token rejected, unknown token rejected", async () => {
  const signed = await json(await fetch(`${base}/api/songs/${songId}/assets/${assetId}/url`, { headers: auth() }));
  const tampered = signed.url.slice(0, -3) + "AAA";
  assert.equal((await fetch(tampered)).status, 403);
  assert.equal((await fetch(`${base}/api/files/garbage`)).status, 403);
});

test("non-media mime is served as attachment (no inline html/svg)", async () => {
  const up = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "text/html", "x-file-name": "a.html", "x-asset-kind": "other" }), body: Buffer.from("<script>alert(1)</script>") });
  const { asset } = await json(up);
  const signed = await json(await fetch(`${base}/api/songs/${songId}/assets/${asset.id}/url`, { headers: auth() }));
  const res = await fetch(signed.url);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.match(res.headers.get("content-disposition"), /^attachment/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  await fetch(`${base}/api/songs/${songId}/assets/${asset.id}`, { method: "DELETE", headers: auth() });
});

test("size limits: per-file and per-song quota", async () => {
  const big = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav" }), body: Buffer.alloc(1024 * 1024 + 1) });
  assert.equal(big.status, 413);
  assert.equal((await json(big)).error, "file_too_large");
  // per-song cap is 1.5MB: one 1MB file fits, a second does not
  const one = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav" }), body: Buffer.alloc(1024 * 1024) });
  assert.equal(one.status, 201);
  const oneId = (await json(one)).asset.id;
  const two = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav" }), body: Buffer.alloc(1024 * 1024) });
  assert.equal(two.status, 413);
  assert.equal((await json(two)).error, "storage_quota_exceeded");
  await fetch(`${base}/api/songs/${songId}/assets/${oneId}`, { method: "DELETE", headers: auth() });
});

test("stem upload replaces the previous file for the same part", async () => {
  await fetch(`${base}/api/songs/${songId}`, { method: "PATCH", headers: auth({ "content-type": "application/json" }), body: JSON.stringify({ confirmedStemParts: ["bass"], instrumentConfirmationStatus: "confirmed" }) });
  const put = () => fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav", "x-stem-part": "bass", "x-file-name": "bass.wav" }), body: Buffer.from("stem") });
  const first = await json(await put());
  const second = await json(await put());
  assert.notEqual(first.asset.id, second.asset.id);
  const song = (await json(await fetch(`${base}/api/songs/${songId}`, { headers: auth() }))).song;
  assert.equal(song.stems.length, 1);
  const files = await readdir(join(dataDir, "uploads", songId));
  assert.equal(files.filter((f) => f.endsWith("bass.wav")).length, 1, "old stem file must be removed from disk");
});

test("delete asset removes file; signed URL then 404", async () => {
  const signed = await json(await fetch(`${base}/api/songs/${songId}/assets/${assetId}/url`, { headers: auth() }));
  const del = await fetch(`${base}/api/songs/${songId}/assets/${assetId}`, { method: "DELETE", headers: auth() });
  assert.equal(del.status, 200);
  assert.equal((await fetch(signed.url)).status, 404);
});

test("delete song removes its files and jobs", async () => {
  const replacement = await fetch(`${base}/api/songs/${songId}/assets`, { method: "POST", headers: auth({ "content-type": "audio/wav", "x-file-name": "delete.wav" }), body: Buffer.from("audio") });
  assert.equal(replacement.status, 201);
  const job = await fetch(`${base}/api/songs/${songId}/analysis`, { method: "POST", headers: auth({ "content-type": "application/json" }), body: "{}" });
  assert.equal(job.status, 202);
  const jobId = (await json(job)).job.id;
  const del = await fetch(`${base}/api/songs/${songId}`, { method: "DELETE", headers: auth() });
  assert.equal(del.status, 200);
  assert.equal((await fetch(`${base}/api/songs/${songId}`, { headers: auth() })).status, 404);
  assert.equal((await fetch(`${base}/api/jobs/${jobId}`, { headers: auth() })).status, 404);
  await assert.rejects(readdir(join(dataDir, "uploads", songId)));
});

test("refresh: valid session gets a new token, invalid gets 401", async () => {
  const ok = await fetch(`${base}/api/auth/refresh`, { method: "POST", headers: auth() });
  assert.equal(ok.status, 200);
  const body = await json(ok);
  assert.equal(body.email, EMAIL);
  assert.equal((await fetch(`${base}/api/songs`, { headers: { authorization: `Bearer ${body.token}` } })).status, 200);
  assert.equal((await fetch(`${base}/api/auth/refresh`, { method: "POST" })).status, 401);
  assert.equal((await fetch(`${base}/api/auth/refresh`, { method: "POST", headers: { authorization: `Bearer ${token.slice(0, -2)}xx` } })).status, 401);
});

test("login rate limit returns 429 after repeated failures", async () => {
  let last;
  for (let i = 0; i < 6; i += 1) last = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, code: `wrong-${i}` }) });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get("retry-after"));
});

test("production mode refuses to start without auth/origins", async () => {
  const proc = spawn(process.execPath, [serverFile], { env: { ...process.env, PULSEROOM_ENV: "production", PULSEROOM_API_PORT: String(await freePort()), PULSEROOM_DATA_FILE: join(dataDir, "x.json") }, stdio: "ignore" });
  const code = await new Promise((resolve) => proc.on("exit", resolve));
  assert.equal(code, 1);
});

test("production same-origin mode starts without a CORS allowlist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-production-"));
  const { proc, base: b } = await startServer({
    PULSEROOM_ENV: "production",
    PULSEROOM_SAME_ORIGIN: "1",
    PULSEROOM_ALLOWED_EMAILS: EMAIL,
    PULSEROOM_AUTH_SECRET: "b".repeat(40),
    PULSEROOM_DEV_LOGIN_CODE: CODE,
    PULSEROOM_DATA_FILE: join(dir, "p.json"),
  });
  try {
    assert.equal((await fetch(`${b}/api/health`)).status, 200);
    assert.equal((await fetch(`${b}/api/health`, { headers: { origin: "https://unexpected.example.com" } })).headers.get("access-control-allow-origin"), null);
  } finally { proc.kill(); await rm(dir, { recursive: true, force: true }); }
});

test("signed URL expires", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-ttl-"));
  const { proc, base: b } = await startServer({ PULSEROOM_DATA_FILE: join(dir, "p.json"), PULSEROOM_SIGNED_URL_TTL_SEC: "1" });
  try {
    const song = (await json(await fetch(`${b}/api/songs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "ttl" }) }))).song;
    const { asset } = await json(await fetch(`${b}/api/songs/${song.id}/assets`, { method: "POST", headers: { "content-type": "audio/wav" }, body: Buffer.from("abc") }));
    const { url } = await json(await fetch(`${b}/api/songs/${song.id}/assets/${asset.id}/url`));
    assert.equal((await fetch(url)).status, 200);
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal((await fetch(url)).status, 403);
  } finally { proc.kill(); await rm(dir, { recursive: true, force: true }); }
});

test("auth-less dev mode binds to loopback only", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-dev-"));
  const { proc, base: b } = await startServer({ PULSEROOM_DATA_FILE: join(dir, "p.json"), PULSEROOM_ALLOWED_EMAILS: "", PULSEROOM_AUTH_SECRET: "" });
  try {
    assert.equal((await fetch(`${b}/api/health`)).status, 200);
    const probe = await new Promise((resolve) => {
      const { port } = new URL(b);
      const { request } = awaitHttp();
      request({ host: externalAddress(), port, path: "/api/health", timeout: 1000 }, () => resolve("reachable")).on("error", () => resolve("refused")).on("timeout", function () { this.destroy(); }).end();
    });
    assert.notEqual(probe, "reachable");
  } finally { proc.kill(); await rm(dir, { recursive: true, force: true }); }
});
import http from "node:http";
import { networkInterfaces } from "node:os";
function awaitHttp() { return http; }
function externalAddress() {
  for (const list of Object.values(networkInterfaces())) for (const n of list ?? []) if (n.family === "IPv4" && !n.internal) return n.address;
  return "127.0.0.2"; // fallback: another loopback alias is still not 127.0.0.1-bound
}
