// [役割] API: /api/files/<署名トークン>（署名付きURLでの音源・画像の配信。ログイン不要、トークンが鍵）
// Signed-URL file delivery. Authorization is the HMAC token itself, so <audio>/<img> need no Bearer header.
import { INLINE_MIME } from "../config.mjs";
import { notFound, safeFileName, sendJson } from "../http.mjs";
import { findAsset } from "../store.mjs";

export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? ""));
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start; let end;
  if (match[1] === "") { const suffix = Number(match[2]); if (suffix === 0) return { invalid: true }; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1); }
  if (start > end || start >= size) return { invalid: true };
  return { start, end };
}

export function createFileRoutes({ store, storage, auth }) {
  async function serveFile(request, response, tokenValue) {
    const grant = auth.readFileToken(tokenValue);
    if (!grant) { sendJson(response, 403, { error: "invalid_or_expired_url" }); return; }
    const song = store.data.songs.find((item) => item.id === grant.songId);
    const asset = song ? findAsset(song, grant.assetId) : null;
    if (!asset?.storageKey) { notFound(response); return; }
    if (typeof storage.presignedGetUrl === "function") {
      try {
        const signedUrl = await storage.presignedGetUrl(asset.storageKey, 300);
        response.writeHead(302, {
          ...response.pulseHeaders,
          location: signedUrl,
          "cache-control": "private, no-store",
        });
        response.end();
        return;
      } catch {
        notFound(response);
        return;
      }
    }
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
    const range = request.headers.range ? parseRange(request.headers.range, size) : null;
    if (range?.invalid) { response.writeHead(416, { ...headers, "content-range": `bytes */${size}` }); response.end(); return; }
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    response.writeHead(range ? 206 : 200, { ...headers, "content-length": size === 0 ? 0 : end - start + 1, ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
    if (request.method === "HEAD" || size === 0) { response.end(); return; }
    const stream = storage.open(asset.storageKey, { start, end });
    stream.on("error", () => response.destroy());
    response.on("close", () => stream.destroy());
    stream.pipe(response);
  }

  return async function handleFileRoutes(request, response, _url, parts) {
    if ((request.method === "GET" || request.method === "HEAD") && parts[0] === "api" && parts[1] === "files" && parts[2] && parts.length === 3) {
      await serveFile(request, response, parts[2]);
      return true;
    }
    return false;
  };
}
