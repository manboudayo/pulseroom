import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createLocalStorage } from "./storage.mjs";
import { createWorker } from "./worker.mjs";

const csv = (value) => String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const intEnv = (name, fallback) => { const value = Number(process.env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };

const IS_PRODUCTION = process.env.PULSEROOM_ENV === "production";
const PORT = Number(process.env.PULSEROOM_API_PORT ?? 8787);
const DATA_FILE = process.env.PULSEROOM_DATA_FILE ?? join(process.cwd(), "server", "data", "pulseroom.json");
const allowedEmails = new Set(csv(process.env.PULSEROOM_ALLOWED_EMAILS).map((email) => email.toLowerCase()));
const allowedOrigins = new Set(csv(process.env.PULSEROOM_ALLOWED_ORIGINS));
const authSecret = process.env.PULSEROOM_AUTH_SECRET ?? "";
const devLoginCode = process.env.PULSEROOM_DEV_LOGIN_CODE ?? "";
const authEnabled = allowedEmails.size > 0 && authSecret.length >= 32;
const TRUST_PROXY = process.env.PULSEROOM_TRUST_PROXY === "1";
const HOST = process.env.PULSEROOM_API_HOST ?? (authEnabled ? "0.0.0.0" : "127.0.0.1");
const PUBLIC_API_URL = (process.env.PULSEROOM_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const MAX_UPLOAD_BYTES = intEnv("PULSEROOM_MAX_UPLOAD_BYTES", 250 * 1024 * 1024);
const MAX_SONG_BYTES = intEnv("PULSEROOM_MAX_SONG_BYTES", 1024 * 1024 * 1024);
const MAX_TOTAL_BYTES = intEnv("PULSEROOM_MAX_TOTAL_BYTES", 10 * 1024 * 1024 * 1024);
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const SIGNED_URL_TTL_SEC = intEnv("PULSEROOM_SIGNED_URL_TTL_SEC", 3600);
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

const ASSET_KINDS = new Set(["audio", "image", "lyrics", "analysis", "other"]);
const STEM_PARTS = new Set(["mix", "vocal", "drums", "bass", "guitar", "piano", "synth", "strings", "other"]);
const INLINE_MIME = /^(audio\/[a-z0-9.+-]+|image\/(png|jpeg|webp|gif))$/;

if (IS_PRODUCTION) {
  const problems = [];
  if (!authEnabled) problems.push("PULSEROOM_ALLOWED_EMAILS と 32文字以上の PULSEROOM_AUTH_SECRET が必要です");
  if (allowedOrigins.size === 0) problems.push("PULSEROOM_ALLOWED_ORIGINS(FrontendのOrigin)が必要です");
  if (devLoginCode.length < 12) problems.push("PULSEROOM_DEV_LOGIN_CODE は12文字以上にしてください(本番ではメール/OAuthへ置き換える前提の暫定値)");
  if (problems.length > 0) { for (const problem of problems) console.error(`[config] ${problem}`); process.exit(1); }
}

const storage = createLocalStorage(join(dirname(DATA_FILE), "."));
const JOB_MAX_ATTEMPTS = intEnv("PULSEROOM_JOB_MAX_ATTEMPTS", 3);
const fileSecret = createHash("sha256").update(`${authSecret || randomBytes(32).toString("hex")}:pulseroom-file-urls`).digest();

const defaultStore = { songs: [], jobs: [] };
let store = structuredClone(defaultStore);
let writeQueue = Promise.resolve();
const loginFailures = new Map();
const worker = createWorker({ getStore: () => store, persistStore: () => persistStore(), storage, ffprobePath: process.env.PULSEROOM_FFPROBE_PATH ?? "ffprobe", maxAttempts: JOB_MAX_ATTEMPTS });

async function loadStore() {
  try {
    store = JSON.parse(await readFile(DATA_FILE, "utf8"));
    if (!Array.isArray(store.songs)) store.songs = [];
    if (!Array.isArray(store.jobs)) store.jobs = [];
  } catch {
    store = structuredClone(defaultStore);
  }
}

function persistStore() {
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(DATA_FILE), { recursive: true });
    const temp = `${DATA_FILE}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(store, null, 2), "utf8");
    await rename(temp, DATA_FILE);
  });
  return writeQueue;
}

function corsHeaders(request) {
  const headers = { vary: "Origin" };
  const origin = request.headers.origin;
  if (allowedOrigins.size === 0) { if (!IS_PRODUCTION) headers["access-control-allow-origin"] = "*"; }
  else if (origin && allowedOrigins.has(origin)) headers["access-control-allow-origin"] = origin;
  return headers;
}

function baseHeaders(request) {
  const headers = {
    ...corsHeaders(request),
    "access-control-expose-headers": "content-length, content-range, accept-ranges",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-resource-policy": "cross-origin",
  };
  const forwardedHttps = TRUST_PROXY && request.headers["x-forwarded-proto"] === "https";
  if (IS_PRODUCTION || forwardedHttps) headers["strict-transport-security"] = "max-age=31536000";
  return headers;
}

function sendJson(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, { ...response.pulseHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) throw new Error("json_too_large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function safeFileName(name) {
  const normalized = String(name || "upload.bin").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return normalized || "upload.bin";
}

function notFound(response) { sendJson(response, 404, { error: "not_found" }); }
function badRequest(response, message) { sendJson(response, 400, { error: "bad_request", message }); }
function publicAsset(asset) { const { storageKey: _storageKey, ...rest } = asset; return rest; }
function publicSong(song) {
  return { ...song, assets: (song.assets ?? []).map(publicAsset), stems: (song.stems ?? []).map(publicAsset), analysisJobId: song.analysisJobId ?? null };
}
function songBytes(song) { return [...(song.assets ?? []), ...(song.stems ?? [])].reduce((sum, asset) => sum + (Number(asset.bytes) || 0), 0); }
function totalBytes() { return store.songs.reduce((sum, song) => sum + songBytes(song), 0); }
function findAsset(song, assetId) {
  return (song.assets ?? []).find((item) => item.id === assetId) ?? (song.stems ?? []).find((item) => item.id === assetId) ?? null;
}

function safeEqual(a, b) {
  const left = createHash("sha256").update(String(a)).digest();
  const right = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(left, right);
}

function encode(value) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function sign(value) { return createHmac("sha256", authSecret).update(value).digest("base64url"); }
function signFile(value) { return createHmac("sha256", fileSecret).update(value).digest("base64url"); }
function createSession(email) {
  const payload = encode({ email, exp: Date.now() + 1000 * 60 * 60 * 24 * 30 });
  return `${payload}.${sign(payload)}`;
}
function readSession(request) {
  const header = request.headers.authorization ?? "";
  if (!header.startsWith("Bearer ") || !authEnabled) return null;
  const [payload, signature] = header.slice("Bearer ".length).split(".");
  if (!payload || !signature) return null;
  try {
    if (!safeEqual(signature, sign(payload))) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data.email !== "string" || !allowedEmails.has(data.email) || Number(data.exp) < Date.now()) return null;
    return { email: data.email };
  } catch { return null; }
}
function requireSession(request, response) {
  if (!authEnabled) return { email: "local-dev" };
  const session = readSession(request);
  if (!session) {
    sendJson(response, 401, { error: "unauthorized", message: "許可されたメールアドレスでログインしてください" });
    return null;
  }
  return session;
}

function createFileToken(songId, assetId) {
  const expiresAt = Date.now() + SIGNED_URL_TTL_SEC * 1000;
  const payload = encode({ s: songId, a: assetId, e: expiresAt });
  return { token: `${payload}.${signFile(payload)}`, expiresAt };
}
function readFileToken(token) {
  const [payload, signature] = String(token).split(".");
  if (!payload || !signature || !safeEqual(signature, signFile(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof data.s !== "string" || typeof data.a !== "string" || !(Number(data.e) > Date.now())) return null;
    return { songId: data.s, assetId: data.a };
  } catch { return null; }
}

function clientIp(request) {
  const forwarded = TRUST_PROXY ? String(request.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
  return forwarded || request.socket.remoteAddress || "unknown";
}
function loginBlockedFor(ip) {
  const entry = loginFailures.get(ip);
  if (!entry) return 0;
  if (entry.resetAt <= Date.now()) { loginFailures.delete(ip); return 0; }
  return entry.count >= LOGIN_MAX_FAILURES ? Math.ceil((entry.resetAt - Date.now()) / 1000) : 0;
}
function recordLoginFailure(ip) {
  const entry = loginFailures.get(ip);
  if (!entry || entry.resetAt <= Date.now()) loginFailures.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  else entry.count += 1;
}

function publicBase(request) {
  if (PUBLIC_API_URL) return PUBLIC_API_URL;
  const proto = TRUST_PROXY && request.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  return `${proto}://${request.headers.host ?? "localhost"}`;
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? ""));
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start; let end;
  if (match[1] === "") { const suffix = Number(match[2]); if (suffix === 0) return { invalid: true }; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1); }
  if (start > end || start >= size) return { invalid: true };
  return { start, end };
}

async function serveFile(request, response, tokenValue) {
  const grant = readFileToken(tokenValue);
  if (!grant) { sendJson(response, 403, { error: "invalid_or_expired_url" }); return; }
  const song = store.songs.find((item) => item.id === grant.songId);
  const asset = song ? findAsset(song, grant.assetId) : null;
  if (!asset?.storageKey) { notFound(response); return; }
  let size;
  try { size = await storage.size(asset.storageKey); } catch { notFound(response); return; }
  const mime = String(asset.mimeType ?? "").toLowerCase().split(";")[0].trim();
  const inline = INLINE_MIME.test(mime);
  const headers = {
    ...response.pulseHeaders,
    "content-type": inline ? mime : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename="${safeFileName(asset.name)}"`,
    "content-security-policy": "default-src 'none'; sandbox",
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
  };
  const rangeHeader = request.headers.range;
  const range = rangeHeader ? parseRange(rangeHeader, size) : null;
  if (range?.invalid) { response.writeHead(416, { ...headers, "content-range": `bytes */${size}` }); response.end(); return; }
  const status = range ? 206 : 200;
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  response.writeHead(status, { ...headers, "content-length": size === 0 ? 0 : end - start + 1, ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
  if (request.method === "HEAD" || size === 0) { response.end(); return; }
  const stream = storage.open(asset.storageKey, { start, end });
  stream.on("error", () => response.destroy());
  response.on("close", () => stream.destroy());
  stream.pipe(response);
}

function validateSongPatch(body) {
  const text = (value, max) => typeof value === "string" && value.length <= max;
  const list = (value, max) => Array.isArray(value) && value.length <= max;
  const checks = {
    title: (v) => text(v, 200) && v.trim().length > 0,
    artist: (v) => text(v, 200),
    youtubeUrl: (v) => text(v, 500),
    durationSec: (v) => Number.isFinite(v) && v >= 0,
    lyricsText: (v) => text(v, 200_000),
    sections: (v) => list(v, 5000),
    lyricLines: (v) => list(v, 20000),
    futureCodes: (v) => list(v, 20000),
    rhythm: (v) => v === null || (typeof v === "object" && !Array.isArray(v)),
    confirmedStemParts: (v) => list(v, STEM_PARTS.size) && v.every((part) => STEM_PARTS.has(part)),
    instrumentConfirmationStatus: (v) => v === "pending" || v === "confirmed",
  };
  const updates = {};
  for (const [key, check] of Object.entries(checks)) {
    if (!(key in body)) continue;
    if (!check(body[key])) return { error: `${key} の値が不正です` };
    updates[key] = key === "title" ? body[key].trim() : body[key];
  }
  return { updates };
}

async function handleUpload(request, response, song) {
  const kind = request.headers["x-asset-kind"] ? String(request.headers["x-asset-kind"]) : "audio";
  if (!ASSET_KINDS.has(kind)) { badRequest(response, "x-asset-kind が不正です"); return; }
  const part = request.headers["x-stem-part"] ? String(request.headers["x-stem-part"]) : null;
  if (part && !STEM_PARTS.has(part)) { badRequest(response, "x-stem-part が不正です"); return; }
  const confirmedParts = Array.isArray(song.confirmedStemParts) ? song.confirmedStemParts : [];
  if (part && !confirmedParts.includes(part)) { sendJson(response, 400, { error: "stem_part_not_confirmed", message: "確認済み楽器編成にないパートです" }); return; }

  const replacing = part ? (song.stems ?? []).find((item) => item.part === part) : null;
  const songRemaining = MAX_SONG_BYTES - songBytes(song) + (Number(replacing?.bytes) || 0);
  const totalRemaining = MAX_TOTAL_BYTES - totalBytes() + (Number(replacing?.bytes) || 0);
  const limit = Math.min(MAX_UPLOAD_BYTES, songRemaining, totalRemaining);
  const declared = Number(request.headers["content-length"]);
  const tooLarge = () => {
    const code = limit === MAX_UPLOAD_BYTES ? "file_too_large" : "storage_quota_exceeded";
    const message = code === "file_too_large" ? `ファイルは${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)}MB以下にしてください` : "保存容量の上限を超えます";
    sendJson(response, 413, { error: code, message }, { connection: "close" });
  };
  if (limit <= 0 || (Number.isFinite(declared) && declared > limit)) { tooLarge(); return; }

  const assetId = randomUUID();
  const name = safeFileName(request.headers["x-file-name"]);
  const storageKey = storage.keyFor(song.id, assetId, name);
  let stored;
  try { stored = await storage.put(storageKey, request, limit); }
  catch (error) {
    if (error instanceof Error && error.message === "file_too_large") { tooLarge(); return; }
    sendJson(response, 400, { error: "invalid_binary" }); return;
  }
  if (stored.bytes === 0) { await storage.remove(storageKey); badRequest(response, "ファイルが空です"); return; }

  const mimeType = String(request.headers["content-type"] || "application/octet-stream").slice(0, 100);
  const asset = { id: assetId, name, kind, mimeType, bytes: stored.bytes, storageKey, part: part || undefined, createdAt: new Date().toISOString() };
  if (part) song.stems = [...(song.stems ?? []).filter((item) => item.part !== part), asset];
  else song.assets = [...(song.assets ?? []), asset];
  song.updatedAt = new Date().toISOString();
  await persistStore();
  if (replacing?.storageKey) await storage.remove(replacing.storageKey);
  sendJson(response, 201, { asset: publicAsset(asset) });
}

async function handle(request, response) {
  response.pulseHeaders = baseHeaders(request);
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      ...response.pulseHeaders,
      "access-control-allow-methods": "GET,HEAD,POST,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type, authorization, range, x-file-name, x-asset-kind, x-stem-part",
      "access-control-max-age": "600",
    });
    response.end();
    return;
  }
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const parts = url.pathname.split("/").filter(Boolean);

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, { ok: true, service: "pulseroom-api", auth: authEnabled ? "allowlist" : "not-configured", time: new Date().toISOString() });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/auth/status") {
    const session = readSession(request);
    sendJson(response, 200, { enabled: authEnabled, authenticated: Boolean(session), email: session?.email ?? null });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    if (!authEnabled) { sendJson(response, 503, { error: "auth_not_configured", message: "PULSEROOM_ALLOWED_EMAILS と PULSEROOM_AUTH_SECRET を設定してください" }); return; }
    const ip = clientIp(request);
    const retryAfter = loginBlockedFor(ip);
    if (retryAfter > 0) { sendJson(response, 429, { error: "too_many_attempts", message: "試行回数が多すぎます。しばらく待ってください" }, { "retry-after": String(retryAfter) }); return; }
    let body;
    try { body = await readJson(request); } catch { badRequest(response, "JSON body is invalid"); return; }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const code = typeof body.code === "string" ? body.code : "";
    const codeOk = devLoginCode.length > 0 && safeEqual(code, devLoginCode);
    if (!allowedEmails.has(email) || !codeOk) { recordLoginFailure(ip); sendJson(response, 401, { error: "invalid_login" }); return; }
    loginFailures.delete(ip);
    sendJson(response, 200, { token: createSession(email), email });
    return;
  }

  // Signed file URLs carry their own authorization (HMAC + expiry), so <audio>/<img> can use them without a Bearer header.
  if ((request.method === "GET" || request.method === "HEAD") && parts[0] === "api" && parts[1] === "files" && parts[2] && parts.length === 3) {
    await serveFile(request, response, parts[2]);
    return;
  }

  if (!requireSession(request, response)) return;

  if (request.method === "GET" && url.pathname === "/api/songs") { sendJson(response, 200, { songs: store.songs.map(publicSong) }); return; }
  if (request.method === "POST" && url.pathname === "/api/songs") {
    let body;
    try { body = await readJson(request); } catch { badRequest(response, "JSON body is invalid"); return; }
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : "未命名曲";
    const now = new Date().toISOString();
    const song = { id: randomUUID(), title, artist: typeof body.artist === "string" ? body.artist.slice(0, 200) : "", youtubeUrl: typeof body.youtubeUrl === "string" ? body.youtubeUrl.slice(0, 500) : "", durationSec: Number.isFinite(body.durationSec) && body.durationSec >= 0 ? body.durationSec : 0, assets: [], stems: [], lyricsText: "", sections: [], lyricLines: [], futureCodes: [], rhythm: null, analysisJobId: null, instrumentConfirmationStatus: "pending", confirmedStemParts: [], createdAt: now, updatedAt: now };
    store.songs.push(song);
    await persistStore();
    sendJson(response, 201, { song: publicSong(song) });
    return;
  }
  if (parts[0] === "api" && parts[1] === "songs" && parts[2]) {
    const song = store.songs.find((item) => item.id === parts[2]);
    if (!song) { notFound(response); return; }
    if (request.method === "GET" && parts.length === 3) { sendJson(response, 200, { song: publicSong(song) }); return; }
    if (request.method === "DELETE" && parts.length === 3) {
      store.songs = store.songs.filter((item) => item.id !== song.id);
      store.jobs = store.jobs.filter((job) => job.songId !== song.id);
      await persistStore();
      await storage.removeSong(song.id);
      sendJson(response, 200, { deleted: true });
      return;
    }
    if (request.method === "POST" && parts[3] === "assets" && parts.length === 4) { await handleUpload(request, response, song); return; }
    if (parts[3] === "assets" && parts[4]) {
      const asset = findAsset(song, parts[4]);
      if (!asset) { notFound(response); return; }
      if (request.method === "GET" && parts[5] === "url" && parts.length === 6) {
        const { token, expiresAt } = createFileToken(song.id, asset.id);
        const path = `/api/files/${token}`;
        sendJson(response, 200, { url: `${publicBase(request)}${path}`, path, expiresAt: new Date(expiresAt).toISOString() });
        return;
      }
      if (request.method === "DELETE" && parts.length === 5) {
        song.assets = (song.assets ?? []).filter((item) => item.id !== asset.id);
        song.stems = (song.stems ?? []).filter((item) => item.id !== asset.id);
        song.updatedAt = new Date().toISOString();
        await persistStore();
        if (asset.storageKey) await storage.remove(asset.storageKey);
        sendJson(response, 200, { deleted: true });
        return;
      }
    }
    if (request.method === "PATCH" && parts.length === 3) {
      let body;
      try { body = await readJson(request); } catch (error) {
        if (error instanceof Error && error.message === "json_too_large") { sendJson(response, 413, { error: "json_too_large" }); return; }
        badRequest(response, "JSON body is invalid"); return;
      }
      // assets / stems are server-owned (set only by the upload endpoint) and are ignored here.
      const result = validateSongPatch(body);
      if (result.error) { badRequest(response, result.error); return; }
      Object.assign(song, result.updates);
      song.updatedAt = new Date().toISOString();
      await persistStore();
      sendJson(response, 200, { song: publicSong(song) });
      return;
    }
    if (request.method === "POST" && parts[3] === "analysis" && parts.length === 4) {
      const active = store.jobs.find((item) => item.songId === song.id && (item.status === "queued" || item.status === "running"));
      if (active) { sendJson(response, 202, { job: active, reused: true }); return; }
      const now = new Date().toISOString();
      const job = { id: randomUUID(), songId: song.id, type: "audio-analysis", status: "queued", stage: "metadata", progress: 0, attempts: 0, maxAttempts: JOB_MAX_ATTEMPTS, error: null, result: null, createdAt: now, updatedAt: now };
      store.jobs.push(job);
      song.analysisJobId = job.id;
      song.updatedAt = now;
      await persistStore();
      worker.kick();
      sendJson(response, 202, { job });
      return;
    }
  }
  if (request.method === "POST" && parts[0] === "api" && parts[1] === "jobs" && parts[2] && parts[3] === "retry" && parts.length === 4) {
    const job = store.jobs.find((item) => item.id === parts[2]);
    if (!job) { notFound(response); return; }
    if (job.status !== "failed") { sendJson(response, 409, { error: "job_not_failed" }); return; }
    Object.assign(job, { status: "queued", progress: 0, attempts: 0, error: null, errorDetail: null, finishedAt: null, updatedAt: new Date().toISOString() });
    await persistStore();
    worker.kick();
    sendJson(response, 202, { job });
    return;
  }
  if (request.method === "GET" && parts[0] === "api" && parts[1] === "jobs" && parts[2]) {
    const job = store.jobs.find((item) => item.id === parts[2]);
    if (!job) { notFound(response); return; }
    sendJson(response, 200, { job });
    return;
  }
  notFound(response);
}

await loadStore();
await worker.recover();
const server = createServer((request, response) => {
  handle(request, response).catch((error) => { console.error(error); if (!response.headersSent) sendJson(response, 500, { error: "internal_error" }); else response.destroy(); });
});
server.listen(PORT, HOST, () => {
  worker.kick();
  console.log(`PulseRoom API listening on http://${HOST}:${PORT}${IS_PRODUCTION ? " (production)" : ""}`);
  console.log(authEnabled ? `Allowlist auth enabled for ${allowedEmails.size} configured email(s).` : "Allowlist auth is not configured; local development mode is active (bound to 127.0.0.1 only).");
});
