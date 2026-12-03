import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { STEM_PARTS } from "../config.mjs";
import { badRequest, notFound, readJson, safeFileName, sendJson } from "../http.mjs";
import { publicAsset, publicSong } from "../store.mjs";
import { analysisInputAssetIds, analysisRevision, bumpAnalysisRevision, selectAnalysisTargets, supersedeAnalysisJobs } from "../analysis-inputs.mjs";
import { downloadYouTubeAudio, validateYouTubeUrl } from "../youtube.mjs";
import { withSongLock } from "../song-lock.mjs";

function validManualRhythmOverrides(value) {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  if ("bpmOverride" in value && value.bpmOverride !== null && !(typeof value.bpmOverride === "number" && Number.isFinite(value.bpmOverride) && value.bpmOverride >= 20 && value.bpmOverride <= 320)) return false;
  if ("beatOffsetMs" in value && !(typeof value.beatOffsetMs === "number" && Number.isFinite(value.beatOffsetMs) && Math.abs(value.beatOffsetMs) <= 60_000)) return false;
  if ("meterOverride" in value && value.meterOverride !== null) {
    const m = value.meterOverride;
    if (typeof m !== "object" || Array.isArray(m)) return false;
    if (!Number.isInteger(m.numerator) || m.numerator < 1 || m.numerator > 16) return false;
    if (!Number.isInteger(m.denominator) || ![2, 4, 8, 16].includes(m.denominator)) return false;
  }
  if ("note" in value && value.note !== null && !(typeof value.note === "string" && value.note.length <= 1000)) return false;
  if ("updatedAt" in value && !(typeof value.updatedAt === "string" && value.updatedAt.length <= 64)) return false;
  return true;
}

// assets / stems / audioMeta are server-owned and deliberately absent: PATCH ignores them.
export function validateSongPatch(body) {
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
    clientProjectId: (v) => text(v, 120) && /^[A-Za-z0-9._:-]+$/.test(v),
    rhythm: (v) => v === null || (typeof v === "object" && !Array.isArray(v)),
    manualRhythmOverrides: validManualRhythmOverrides,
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

export function createSongRoutes({ config, store, storage, worker, handleAssetRoutes }) {
  const db = store.data;
  return async function handleSongRoutes(request, response, url, parts) {
    if (request.method === "GET" && url.pathname === "/api/songs") { sendJson(response, 200, { songs: db.songs.map(publicSong) }); return true; }
    if (request.method === "POST" && url.pathname === "/api/songs") {
      let body;
      try { body = await readJson(request, config.maxJsonBytes); } catch { badRequest(response, "JSON body is invalid"); return true; }
      const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 200) : "未命名曲";
      const now = new Date().toISOString();
      const song = { id: randomUUID(), clientProjectId: typeof body.clientProjectId === "string" ? body.clientProjectId.slice(0, 120) : null, title, artist: typeof body.artist === "string" ? body.artist.slice(0, 200) : "", youtubeUrl: typeof body.youtubeUrl === "string" ? body.youtubeUrl.slice(0, 500) : "", durationSec: Number.isFinite(body.durationSec) && body.durationSec >= 0 ? body.durationSec : 0, assets: [], stems: [], lyricsText: "", sections: [], lyricLines: [], futureCodes: [], rhythm: null, manualRhythmOverrides: null, analysisJobId: null, analysisRevision: 0, instrumentConfirmationStatus: "pending", confirmedStemParts: [], createdAt: now, updatedAt: now };
      db.songs.push(song);
      await store.persist();
      sendJson(response, 201, { song: publicSong(song) });
      return true;
    }
    if (!(parts[0] === "api" && parts[1] === "songs" && parts[2])) return false;
    const song = db.songs.find((item) => item.id === parts[2]);
    if (!song) { notFound(response); return true; }

    if (request.method === "GET" && parts.length === 3) { sendJson(response, 200, { song: publicSong(song) }); return true; }
    if (request.method === "POST" && parts[3] === "youtube" && parts.length === 4) {
      let body;
      try { body = await readJson(request, config.maxJsonBytes); } catch { badRequest(response, "JSON body is invalid"); return true; }
      const checked = validateYouTubeUrl(body.url);
      if (checked.error) { sendJson(response, 400, { error: checked.error, message: "YouTubeの動画URL（プレイリスト不可）を入力してください" }); return true; }
      await withSongLock(song.id, async () => {
        const replacing = (song.assets ?? []).find((item) => item.source === "youtube");
        const replacingBytes = Number(replacing?.bytes) || 0;
        const songUsed = (song.assets ?? []).reduce((sum, asset) => sum + (Number(asset.bytes) || 0), 0) + (song.stems ?? []).reduce((sum, asset) => sum + (Number(asset.bytes) || 0), 0);
        const totalUsed = db.songs.reduce((sum, item) => sum + [...(item.assets ?? []), ...(item.stems ?? [])].reduce((inner, asset) => inner + (Number(asset.bytes) || 0), 0), 0);
        const remaining = config.maxSongBytes - songUsed + replacingBytes;
        const limit = Math.min(config.maxUploadBytes, remaining, config.maxTotalBytes - totalUsed + replacingBytes);
        if (limit <= 0) { sendJson(response, 413, { error: "storage_quota_exceeded", message: "保存容量の上限を超えます" }); return; }
        let downloaded;
        let createdStorageKey;
        let committed = false;
        try {
          downloaded = await downloadYouTubeAudio({ url: checked.url, tempRoot: tmpdir(), ytDlpPath: config.ytDlpPath, maxBytes: limit, timeoutMs: config.youtubeDownloadTimeoutMs });
          const assetId = randomUUID();
          const name = safeFileName(`youtube-${assetId}.${downloaded.fileName.split(".").pop() || "audio"}`);
          const storageKey = storage.keyFor(song.id, assetId, name);
          createdStorageKey = storageKey;
          const extension = name.split(".").pop()?.toLowerCase() ?? "";
          const mimeType = { mp3: "audio/mpeg", m4a: "audio/mp4", webm: "audio/webm", opus: "audio/ogg", ogg: "audio/ogg", wav: "audio/wav", flac: "audio/flac" }[extension] ?? "application/octet-stream";
          const stored = await storage.put(storageKey, createReadStream(downloaded.filePath), limit, mimeType);
          const asset = { id: assetId, name, kind: "audio", mimeType, bytes: stored.bytes, storageKey, source: "youtube", sourceUrl: checked.url, createdAt: new Date().toISOString() };
          song.assets = [...(song.assets ?? []).filter((item) => item.source !== "youtube"), asset];
          song.youtubeUrl = checked.url;
          bumpAnalysisRevision(song);
          supersedeAnalysisJobs(store, song);
          song.updatedAt = new Date().toISOString();
          await store.persist();
          committed = true;
          if (replacing?.storageKey) await storage.remove(replacing.storageKey).catch(() => undefined);
          sendJson(response, 201, { asset: publicAsset(asset), song: publicSong(song) });
        } catch (error) {
          if (!committed && createdStorageKey) await storage.remove(createdStorageKey).catch(() => undefined);
          const code = error instanceof Error ? error.message : "youtube_download_failed";
          const messages = { yt_dlp_not_found: "YouTube取得機能がサーバーに準備されていません", youtube_download_timeout: "YouTube取得がタイムアウトしました", youtube_download_failed: "YouTube音源の取得に失敗しました", youtube_file_too_large: "取得した音源がサイズ上限を超えました", file_too_large: "取得した音源がサイズ上限を超えました" };
          const status = code === "yt_dlp_not_found" ? 503 : (code === "youtube_file_too_large" || code === "file_too_large") ? 413 : 502;
          sendJson(response, status, { error: code, message: messages[code] ?? "YouTube音源の取得に失敗しました" });
        } finally { await downloaded?.cleanup?.(); }
      });
      return true;
    }
    if (request.method === "DELETE" && parts.length === 3) {
      await withSongLock(song.id, async () => {
        db.songs = db.songs.filter((item) => item.id !== song.id);
        db.jobs = db.jobs.filter((job) => job.songId !== song.id);
        await store.persist();
        await storage.removeSong(song.id);
        sendJson(response, 200, { deleted: true });
      });
      return true;
    }
    if (await handleAssetRoutes(request, response, song, parts)) return true;
    if (request.method === "PATCH" && parts.length === 3) {
      let body;
      try { body = await readJson(request, config.maxJsonBytes); } catch (error) {
        if (error instanceof Error && error.message === "json_too_large") { sendJson(response, 413, { error: "json_too_large" }); return true; }
        badRequest(response, "JSON body is invalid"); return true;
      }
      const result = validateSongPatch(body);
      if (result.error) { badRequest(response, result.error); return true; }
      Object.assign(song, result.updates);
      song.updatedAt = new Date().toISOString();
      await store.persist();
      sendJson(response, 200, { song: publicSong(song) });
      return true;
    }
    if (request.method === "POST" && parts[3] === "analysis" && parts.length === 4) {
      if (!selectAnalysisTargets(song).some((target) => target.label === "main")) {
        sendJson(response, 409, { error: "no_audio_asset", message: "解析前に音源ファイルまたはYouTube音源を取り込んでください" });
        return true;
      }
      const revision = analysisRevision(song);
      const inputAssetIds = analysisInputAssetIds(song);
      const matches = (item) => item.songId === song.id && item.analysisRevision === revision && Array.isArray(item.inputAssetIds) && item.inputAssetIds.length === inputAssetIds.length && item.inputAssetIds.every((id, index) => id === inputAssetIds[index]);
      const active = db.jobs.find((item) => matches(item) && (item.status === "queued" || item.status === "running"));
      if (active) { sendJson(response, 202, { job: active, reused: true }); return true; }
      const completed = db.jobs.find((item) => matches(item) && item.status === "succeeded");
      if (completed) { sendJson(response, 202, { job: completed, reused: true, alreadyAnalyzed: true }); return true; }
      const now = new Date().toISOString();
      const job = { id: randomUUID(), songId: song.id, type: "audio-analysis", status: "queued", stage: "metadata", progress: 0, attempts: 0, maxAttempts: config.jobMaxAttempts, analysisRevision: revision, inputAssetIds, error: null, result: null, createdAt: now, updatedAt: now };
      db.jobs.push(job);
      song.analysisJobId = job.id;
      song.updatedAt = now;
      await store.persist();
      worker.kick();
      sendJson(response, 202, { job });
      return true;
    }
    return false;
  };
}
