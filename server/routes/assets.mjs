// [役割] API: /api/songs/<id>/assets（アップロード・削除・署名URLの発行）。songs.mjs から呼ばれる
import { randomUUID } from "node:crypto";
import { ASSET_KINDS, STEM_PARTS } from "../config.mjs";
import { badRequest, notFound, publicBase, safeFileName, sendJson } from "../http.mjs";
import { findAsset, publicAsset, songBytes, totalBytes } from "../store.mjs";
import { bumpAnalysisRevision, supersedeAnalysisJobs } from "../analysis-inputs.mjs";
import { withSongLock } from "../song-lock.mjs";

export function createAssetRoutes({ config, store, storage, auth }) {
  async function upload(request, response, song) {
    const kind = request.headers["x-asset-kind"] ? String(request.headers["x-asset-kind"]) : "audio";
    if (!ASSET_KINDS.has(kind)) { badRequest(response, "x-asset-kind が不正です"); return; }
    const part = request.headers["x-stem-part"] ? String(request.headers["x-stem-part"]) : null;
    if (part && !STEM_PARTS.has(part)) { badRequest(response, "x-stem-part が不正です"); return; }
    const confirmedParts = Array.isArray(song.confirmedStemParts) ? song.confirmedStemParts : [];
    if (part && !confirmedParts.includes(part)) { sendJson(response, 400, { error: "stem_part_not_confirmed", message: "確認済み楽器編成にないパートです" }); return; }

    await withSongLock(song.id, async () => {
      const replacing = part ? (song.stems ?? []).find((item) => item.part === part) : null;
      const replacingBytes = Number(replacing?.bytes) || 0;
      const songRemaining = config.maxSongBytes - songBytes(song) + replacingBytes;
      const totalRemaining = config.maxTotalBytes - totalBytes(store.data) + replacingBytes;
      const limit = Math.min(config.maxUploadBytes, songRemaining, totalRemaining);
      const declared = Number(request.headers["content-length"]);
      const tooLarge = () => {
        const code = limit === config.maxUploadBytes ? "file_too_large" : "storage_quota_exceeded";
        const message = code === "file_too_large" ? `ファイルは${Math.floor(config.maxUploadBytes / 1024 / 1024)}MB以下にしてください` : "保存容量の上限を超えます";
        sendJson(response, 413, { error: code, message }, { connection: "close" });
      };
      if (limit <= 0 || (Number.isFinite(declared) && declared > limit)) { tooLarge(); return; }

      const assetId = randomUUID();
      const rawHeaderName = request.headers["x-file-name"];
      let decodedName = rawHeaderName;
      if (typeof rawHeaderName === "string") {
        try { decodedName = decodeURIComponent(rawHeaderName); } catch { decodedName = rawHeaderName; }
      }
      const name = safeFileName(decodedName);
      const storageKey = storage.keyFor(song.id, assetId, name);
      const mimeType = String(request.headers["content-type"] || "application/octet-stream").slice(0, 100);
      let stored;
      try { stored = await storage.put(storageKey, request, limit, mimeType); }
      catch (error) {
        if (error instanceof Error && error.message === "file_too_large") { tooLarge(); return; }
        sendJson(response, 400, { error: "invalid_binary" }); return;
      }
      if (stored.bytes === 0) { await storage.remove(storageKey); badRequest(response, "ファイルが空です"); return; }

      const asset = { id: assetId, name, kind, mimeType, bytes: stored.bytes, storageKey, part: part || undefined, createdAt: new Date().toISOString() };
      const prevStems = song.stems;
      const prevAssets = song.assets;
      if (part) song.stems = [...(song.stems ?? []).filter((item) => item.part !== part), asset];
      else song.assets = [...(song.assets ?? []), asset];
      bumpAnalysisRevision(song);
      supersedeAnalysisJobs(store, song);
      song.updatedAt = new Date().toISOString();
      try {
        await store.persist();
      } catch (error) {
        song.stems = prevStems;
        song.assets = prevAssets;
        await storage.remove(storageKey).catch(() => undefined);
        throw error;
      }
      if (replacing?.storageKey) await storage.remove(replacing.storageKey).catch(() => undefined);
      sendJson(response, 201, { asset: publicAsset(asset) });
    });
  }

  // Called with the song already resolved; parts = ["api","songs",id,"assets",...]
  return async function handleAssetRoutes(request, response, song, parts) {
    if (parts[3] !== "assets") return false;
    if (request.method === "POST" && parts.length === 4) { await upload(request, response, song); return true; }
    if (!parts[4]) return false;
    const asset = findAsset(song, parts[4]);
    if (!asset) { notFound(response); return true; }
    if (request.method === "GET" && parts[5] === "url" && parts.length === 6) {
      const { token, expiresAt } = auth.createFileToken(song.id, asset.id);
      const path = `/api/files/${token}`;
      sendJson(response, 200, { url: `${publicBase(config, request)}${path}`, path, expiresAt: new Date(expiresAt).toISOString() });
      return true;
    }
    if (request.method === "DELETE" && parts.length === 5) {
      await withSongLock(song.id, async () => {
        // A separated stem is not an analysis input: deleting it does not restart analysis.
        // Deleting the audio a separation came from also deletes that separation.
        const isAutoStem = asset.kind === "auto_stem";
        const orphans = isAutoStem ? [asset] : (song.autoStems ?? []).filter((item) => item.sourceAssetId === asset.id);
        const gone = new Set([asset.id, ...orphans.map((item) => item.id)]);
        song.assets = (song.assets ?? []).filter((item) => !gone.has(item.id));
        song.stems = (song.stems ?? []).filter((item) => !gone.has(item.id));
        song.autoStems = (song.autoStems ?? []).filter((item) => !gone.has(item.id));
        if (!isAutoStem) {
          bumpAnalysisRevision(song);
          supersedeAnalysisJobs(store, song);
        }
        song.updatedAt = new Date().toISOString();
        await store.persist();
        for (const item of [asset, ...orphans]) if (item.storageKey) await storage.remove(item.storageKey).catch(() => undefined);
        sendJson(response, 200, { deleted: true });
      });
      return true;
    }
    return false;
  };
}
