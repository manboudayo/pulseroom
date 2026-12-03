import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

const PORT = Number(process.env.PULSEROOM_API_PORT ?? 8787);
const DATA_FILE = process.env.PULSEROOM_DATA_FILE ?? join(process.cwd(), "server", "data", "pulseroom.json");
const allowedEmails = new Set((process.env.PULSEROOM_ALLOWED_EMAILS ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean));
const authSecret = process.env.PULSEROOM_AUTH_SECRET ?? "";
const devLoginCode = process.env.PULSEROOM_DEV_LOGIN_CODE ?? "";
const authEnabled = allowedEmails.size > 0 && authSecret.length >= 32;

const defaultStore = { songs: [], jobs: [] };
let store = defaultStore;
let writeQueue = Promise.resolve();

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
    await writeFile(DATA_FILE, JSON.stringify(store, null, 2), "utf8");
  });
  return writeQueue;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
    "access-control-expose-headers": "content-length",
    "x-content-type-options": "nosniff",
    "access-control-allow-headers": "content-type, authorization, x-file-name, x-asset-kind, x-stem-part",
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readBinary(request, maxBytes = 250 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("file_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function safeFileName(name) {
  const normalized = String(name || "upload.bin").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
  return normalized || "upload.bin";
}

function notFound(response) { sendJson(response, 404, { error: "not_found" }); }
function badRequest(response, message) { sendJson(response, 400, { error: "bad_request", message }); }
function publicSong(song) { return { ...song, assets: song.assets ?? [], stems: song.stems ?? [], analysisJobId: song.analysisJobId ?? null }; }

function encode(value) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function sign(value) { return createHmac("sha256", authSecret).update(value).digest("base64url"); }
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
    const expected = sign(payload);
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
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

async function handle(request, response) {
  if (request.method === "OPTIONS") {
    response.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST,PATCH,OPTIONS",
    "access-control-expose-headers": "content-length",
    "x-content-type-options": "nosniff", "access-control-allow-headers": "content-type, authorization" });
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
    let body;
    try { body = await readJson(request); } catch { badRequest(response, "JSON body is invalid"); return; }
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const code = typeof body.code === "string" ? body.code : "";
    if (!allowedEmails.has(email) || !devLoginCode || code !== devLoginCode) { sendJson(response, 401, { error: "invalid_login" }); return; }
    sendJson(response, 200, { token: createSession(email), email });
    return;
  }
  if (!requireSession(request, response)) return;

  if (request.method === "GET" && url.pathname === "/api/songs") { sendJson(response, 200, { songs: store.songs.map(publicSong) }); return; }
  if (request.method === "POST" && url.pathname === "/api/songs") {
    let body;
    try { body = await readJson(request); } catch { badRequest(response, "JSON body is invalid"); return; }
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "未命名曲";
    const song = { id: randomUUID(), title, artist: typeof body.artist === "string" ? body.artist : "", youtubeUrl: typeof body.youtubeUrl === "string" ? body.youtubeUrl : "", durationSec: Number.isFinite(body.durationSec) ? body.durationSec : 0, assets: [], stems: [], lyricsText: "", sections: [], lyricLines: [], futureCodes: [], rhythm: null, analysisJobId: null, instrumentConfirmationStatus: "pending", confirmedStemParts: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    store.songs.push(song);
    await persistStore();
    sendJson(response, 201, { song: publicSong(song) });
    return;
  }
  if (parts[0] === "api" && parts[1] === "songs" && parts[2]) {
    const song = store.songs.find((item) => item.id === parts[2]);
    if (!song) { notFound(response); return; }
    if (request.method === "GET" && parts.length === 3) { sendJson(response, 200, { song: publicSong(song) }); return; }
    if (request.method === "POST" && parts[3] === "assets" && parts.length === 4) {
      let bytes;
      try { bytes = await readBinary(request); } catch (error) {
        if (error instanceof Error && error.message === "file_too_large") { sendJson(response, 413, { error: "file_too_large", message: "ファイルは250MB以下にしてください" }); return; }
        sendJson(response, 400, { error: "invalid_binary" }); return;
      }
      if (bytes.length === 0) { badRequest(response, "ファイルが空です"); return; }
      const part = request.headers["x-stem-part"] ? String(request.headers["x-stem-part"]) : null;
      const confirmedParts = Array.isArray(song.confirmedStemParts) ? song.confirmedStemParts : [];
      if (part && !confirmedParts.includes(part)) { sendJson(response, 400, { error: "stem_part_not_confirmed", message: "確認済み楽器編成にないパートです" }); return; }
      const kind = request.headers["x-asset-kind"] ? String(request.headers["x-asset-kind"]) : (part ? "audio" : "audio");
      const name = safeFileName(request.headers["x-file-name"]);
      const storageKey = join("uploads", song.id, `${randomUUID()}-${name}`);
      const absolutePath = join(dirname(DATA_FILE), storageKey);
      await mkdir(dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, bytes);
      const asset = { id: randomUUID(), name, kind, mimeType: request.headers["content-type"] || "application/octet-stream", bytes: bytes.length, storageKey, part: part || undefined, createdAt: new Date().toISOString() };
      if (part) song.stems = [...(song.stems ?? []).filter((item) => item.part !== part), asset];
      else song.assets = [...(song.assets ?? []), asset];
      song.updatedAt = new Date().toISOString();
      await persistStore();
      sendJson(response, 201, { asset });
      return;
    }
    if (request.method === "PATCH" && parts.length === 3) {
      let body;
      try { body = await readJson(request); } catch { badRequest(response, "JSON body is invalid"); return; }
      const allowed = ["title", "artist", "youtubeUrl", "durationSec", "assets", "stems", "lyricsText", "sections", "lyricLines", "futureCodes", "rhythm", "confirmedStemParts", "instrumentConfirmationStatus"];
      for (const key of allowed) if (key in body) song[key] = body[key];
      song.updatedAt = new Date().toISOString();
      await persistStore();
      sendJson(response, 200, { song: publicSong(song) });
      return;
    }
    if (request.method === "POST" && parts[3] === "analysis" && parts.length === 4) {
      const job = { id: randomUUID(), songId: song.id, type: "audio-analysis", status: "queued", progress: 0, attempts: 0, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      store.jobs.push(job);
      song.analysisJobId = job.id;
      song.updatedAt = new Date().toISOString();
      await persistStore();
      sendJson(response, 202, { job });
      return;
    }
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
const server = createServer((request, response) => {
  handle(request, response).catch((error) => { console.error(error); sendJson(response, 500, { error: "internal_error" }); });
});
server.listen(PORT, "0.0.0.0", () => {
  console.log(`PulseRoom API listening on http://0.0.0.0:${PORT}`);
  console.log(authEnabled ? `Allowlist auth enabled for ${allowedEmails.size} configured email(s).` : "Allowlist auth is not configured; local development mode is active.");
});
