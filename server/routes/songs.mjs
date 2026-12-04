// [役割] API: /api/songs と /api/songs/<id>（曲の作成・取得・更新・削除、/youtube 取込、/analysis 開始、/lyrics/align）
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { STEM_PARTS } from "../config.mjs";
import { badRequest, notFound, readJson, safeFileName, sendJson } from "../http.mjs";
import { publicAsset, publicSong } from "../store.mjs";
import { analysisInputAssetIds, analysisRevision, bumpAnalysisRevision, selectAnalysisTargets, supersedeAnalysisJobs } from "../analysis-inputs.mjs";
import { downloadYouTubeAudio, validateYouTubeUrl } from "../youtube.mjs";
import { withSongLock } from "../song-lock.mjs";
import { alignLyricsToTranscript, transcribeAudioFile } from "../lyrics-align.mjs";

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

const ALLOWED_METERS = new Set(["1/4", "2/4", "3/4", "4/4", "5/4", "6/4", "7/4", "3/8", "5/8", "6/8", "7/8", "9/8", "12/8"]);

/**
 * The user's corrected meter / tempo timetable. null clears it (back to the automatic one).
 * Rows are kept in time order; BPM 20–400; at most 2000 rows each.
 */
export function validManualTimeline(value) {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const finiteTime = (t) => Number.isFinite(t) && t >= 0 && t <= 24 * 3600;
  const sorted = (rows) => rows.every((row, i) => i === 0 || row.startSec >= rows[i - 1].startSec);
  const { meterRows, tempoRows, firstDownbeatSec } = value;
  if (!Array.isArray(meterRows) || meterRows.length > 2000 || !Array.isArray(tempoRows) || tempoRows.length > 2000) return false;
  if (!meterRows.every((row) => row && finiteTime(row.startSec) && ALLOWED_METERS.has(`${row.numerator}/${row.denominator}`))) return false;
  const bpmOk = (b) => Number.isFinite(b) && b >= 20 && b <= 400;
  if (!tempoRows.every((row) => row && finiteTime(row.startSec) && bpmOk(row.bpm) && (row.bpmEnd === null || row.bpmEnd === undefined || bpmOk(row.bpmEnd)))) return false;
  if (!sorted(meterRows) || !sorted(tempoRows)) return false;
  return firstDownbeatSec === undefined || firstDownbeatSec === null || finiteTime(firstDownbeatSec);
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
    manualTimeline: validManualTimeline,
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
    if (request.method === "POST" && parts[3] === "lyrics" && parts[4] === "align" && parts.length === 5) {
      let body = {};
      try { body = await readJson(request, config.maxJsonBytes); } catch { badRequest(response, "JSON body is invalid"); return true; }
      const inputLines = Array.isArray(body.lyricLines) && body.lyricLines.length > 0
        ? body.lyricLines
        : (Array.isArray(song.lyricLines) && song.lyricLines.length > 0
          ? song.lyricLines
          : String(body.lyricsText ?? song.lyricsText ?? "")
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .map((text, index) => ({ id: `line-${index + 1}`, text, startSec: null, endSec: null })));
      if (inputLines.length === 0) {
        sendJson(response, 409, { error: "no_lyrics", message: "タイミング推定の前に歌詞を入力してセクション候補を作成してください" });
        return true;
      }
      const vocalStem = (song.stems ?? []).find((item) => item.part === "vocal");
      const mainAudio = (song.assets ?? []).find((item) => item.kind === "audio");
      const targetAsset = vocalStem ?? mainAudio;
      if (!targetAsset?.storageKey) {
        sendJson(response, 409, { error: "no_audio_asset", message: "タイミング推定の前に音源ファイルまたはボーカルstemを取り込んでください" });
        return true;
      }
      if (!config.manusApiUrl || !config.manusApiKey) {
        sendJson(response, 503, { error: "speech_api_not_configured", message: "音声文字起こしAPIが未設定のため自動タイミング推定は利用できません（手動打刻をご利用ください）" });
        return true;
      }
      await withSongLock(song.id, async () => {
        let materialized;
        try {
          materialized = await storage.materialize(targetAsset.storageKey);
          const language = typeof body.language === "string" && body.language.trim() ? body.language.trim().slice(0, 16) : undefined;
          const transcription = await transcribeAudioFile({
            filePath: materialized.path,
            fileName: targetAsset.name,
            mimeType: targetAsset.mimeType,
            language,
            apiUrl: config.manusApiUrl,
            apiKey: config.manusApiKey,
          });
          const durationSec = song.audioMeta?.main?.durationSec ?? song.durationSec ?? 0;
          const aligned = alignLyricsToTranscript(inputLines, transcription, { durationSec });
          const sampleRate = song.audioMeta?.main?.sampleRate ?? song.rhythm?.sampleRate ?? 44100;
          const mergedLines = inputLines.map((orig, index) => {
            const cand = aligned.lines[index];
            if (!cand) return orig;
            return {
              ...orig,
              text: orig.text, // Canonical user text is strictly immutable
              startSec: cand.startSec,
              endSec: cand.endSec,
              startSample: cand.startSec !== null ? Math.round(cand.startSec * sampleRate) : null,
              endSample: cand.endSec !== null ? Math.round(cand.endSec * sampleRate) : null,
              confidence: cand.confidence,
              alignmentSource: cand.alignmentSource,
            };
          });
          if (body.apply !== false) {
            song.lyricLines = mergedLines;
            song.updatedAt = new Date().toISOString();
            await store.persist();
          }
          sendJson(response, 200, {
            sourceAssetId: targetAsset.id,
            sourceKind: vocalStem ? "vocal_stem" : "main_audio",
            matchedCount: aligned.matchedCount,
            interpolatedCount: aligned.interpolatedCount,
            transcriptChars: aligned.transcriptChars,
            lyricLines: mergedLines,
            song: publicSong(song),
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : "alignment_failed";
          const status = code === "speech_api_not_configured" ? 503 : code === "audio_too_large_for_transcription" ? 413 : 502;
          const message = code === "audio_too_large_for_transcription"
            ? "音源ファイルが文字起こし上限（95MB）を超えています"
            : "音声からの歌詞タイミング推定に失敗しました";
          sendJson(response, status, { error: code.split(":")[0], message });
        } finally {
          await materialized?.cleanup?.();
        }
      });
      return true;
    }
    return false;
  };
}
