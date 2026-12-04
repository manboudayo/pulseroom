// [役割] 音源ファイルの保存先を選ぶ（MANUS_API_URL/KEY あり → Manus Private Storage、なし → ローカルディスク）
// Storage abstraction: Manus Private Object Storage (private/*) when runtime credentials exist,
// falling back to atomic local-disk private storage in local development and unit tests.
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

function asciiKeySegment(name) {
  const safe = String(name ?? "file.bin")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+/, "")
    .slice(0, 80);
  return safe || "file.bin";
}

async function writeBoundedTemp(tempPath, source, maxBytes) {
  await mkdir(dirname(tempPath), { recursive: true });
  const out = createWriteStream(tempPath);
  let size = 0;
  try {
    await new Promise((resolveDone, reject) => {
      out.on("error", reject);
      out.on("finish", resolveDone);
      source.on("error", reject);
      source.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error("file_too_large"));
          source.unpipe(out);
          out.destroy();
        }
      });
      source.pipe(out);
    });
    return size;
  } catch (error) {
    out.destroy();
    await rm(tempPath, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
    throw error;
  }
}

export function createLocalStorage(rootDir) {
  const root = resolve(rootDir);

  function resolveKey(key) {
    const absolute = resolve(root, key);
    if (absolute !== root && !absolute.startsWith(root + sep)) throw new Error("invalid_storage_key");
    return absolute;
  }

  return {
    kind: "local",
    keyFor(songId, assetId, name) { return join("uploads", songId, `${assetId}-${name}`); },

    // Streams the request body to a temp file and atomically renames on completion,
    // aborting as soon as maxBytes is exceeded so partial files are never exposed.
    async put(key, source, maxBytes) {
      const target = resolveKey(key);
      const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      const size = await writeBoundedTemp(temp, source, maxBytes);
      try {
        await rename(temp, target);
      } catch (error) {
        await rm(temp, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
        throw error;
      }
      return { bytes: size };
    },

    absolutePath(key) { return resolveKey(key); },
    async materialize(key) { return { path: resolveKey(key), cleanup: async () => undefined }; },
    async size(key) { return (await stat(resolveKey(key))).size; },
    open(key, range) { return createReadStream(resolveKey(key), range); },
    async remove(key) { await rm(resolveKey(key), { force: true, maxRetries: 10, retryDelay: 80 }); },
    async removeSong(songId) { await rm(resolveKey(join("uploads", songId)), { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); },
  };
}

/**
 * Manus V2 Private Object Storage backend.
 * Always stores under the strict `private/` prefix so `/manus-storage/*` never exposes files publicly.
 * Keeps an ephemeral local cache for FFmpeg/ffprobe and re-downloads transparently on cold start.
 */
export function createManusPrivateStorage({ apiUrl, apiKey, cacheDir, fetchImpl = fetch }) {
  const baseUrl = String(apiUrl).replace(/\/+$/, "");
  const cacheRoot = resolve(cacheDir);

  function assertPrivateKey(key) {
    const normalized = String(key ?? "");
    if (!normalized.startsWith("private/") || !/^[\x21-\x7E]+$/.test(normalized) || normalized.includes("..")) {
      throw new Error("invalid_private_storage_key");
    }
    return normalized;
  }

  function cachePathFor(key) {
    const safeKey = assertPrivateKey(key);
    const absolute = resolve(cacheRoot, safeKey);
    if (absolute !== cacheRoot && !absolute.startsWith(cacheRoot + sep)) throw new Error("invalid_storage_key");
    return absolute;
  }

  async function presign(endpoint, key, extraQuery = "") {
    const safeKey = assertPrivateKey(key);
    const url = `${baseUrl}/v1/storage/presign/${endpoint}?path=${encodeURIComponent(safeKey)}${extraQuery}`;
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}` },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body?.url) {
      throw new Error(`storage_presign_${endpoint}_failed:${response.status}:${body?.error ?? "unknown"}`);
    }
    return String(body.url);
  }

  return {
    kind: "manus-private",

    keyFor(songId, assetId, name) {
      return `private/pulseroom/songs/${asciiKeySegment(songId)}/${asciiKeySegment(assetId)}-${asciiKeySegment(name)}`;
    },

    async put(key, source, maxBytes, contentType = "application/octet-stream") {
      const safeKey = assertPrivateKey(key);
      const cached = cachePathFor(safeKey);
      const temp = `${cached}.${process.pid}.${randomUUID()}.tmp`;
      const size = await writeBoundedTemp(temp, source, maxBytes);
      try {
        const putUrl = await presign("put", safeKey);
        const uploadRes = await fetchImpl(putUrl, {
          method: "PUT",
          headers: {
            "content-type": contentType || "application/octet-stream",
            "content-length": String(size),
          },
          body: createReadStream(temp),
          duplex: "half",
        });
        if (!uploadRes.ok) throw new Error(`storage_upload_failed:${uploadRes.status}`);
        await rename(temp, cached);
      } catch (error) {
        await rm(temp, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
        throw error;
      }
      return { bytes: size };
    },

    async presignedGetUrl(key, expiresSec = 300) {
      const ttl = Math.min(300, Math.max(30, Math.round(Number(expiresSec) || 300)));
      return presign("get", key, `&expires=${ttl}`);
    },

    absolutePath(key) {
      return cachePathFor(key);
    },

    async materialize(key) {
      const cached = cachePathFor(key);
      try {
        await access(cached);
        return { path: cached, cleanup: async () => undefined };
      } catch {
        // Cold container or evicted cache: download from private object storage into cache.
      }
      const getUrl = await this.presignedGetUrl(key, 300);
      const response = await fetchImpl(getUrl, { method: "GET" });
      if (!response.ok || !response.body) throw new Error(`storage_materialize_failed:${response.status}`);
      await mkdir(dirname(cached), { recursive: true });
      const temp = `${cached}.${process.pid}.${randomUUID()}.dl`;
      try {
        await pipeline(Readable.fromWeb(response.body), createWriteStream(temp));
        await rename(temp, cached);
      } catch (error) {
        await rm(temp, { force: true, maxRetries: 6, retryDelay: 50 }).catch(() => undefined);
        throw error;
      }
      return { path: cached, cleanup: async () => undefined };
    },

    async size(key) {
      return (await stat(cachePathFor(key))).size;
    },

    open(key, range) {
      return createReadStream(cachePathFor(key), range);
    },

    // Runtime API has no object delete operation; remove local cache and rely on DB soft/record delete
    // so authenticated routes immediately return 404 for removed assets.
    async remove(key) {
      await rm(cachePathFor(key), { force: true, maxRetries: 10, retryDelay: 80 }).catch(() => undefined);
    },

    async removeSong(songId) {
      const dir = resolve(cacheRoot, "private", "pulseroom", "songs", asciiKeySegment(songId));
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }).catch(() => undefined);
    },
  };
}

export function createConfiguredStorage({ rootDir, manusApiUrl, manusApiKey }) {
  if (manusApiUrl && manusApiKey) {
    return createManusPrivateStorage({
      apiUrl: manusApiUrl,
      apiKey: manusApiKey,
      cacheDir: join(rootDir, "object-cache"),
    });
  }
  return createLocalStorage(rootDir);
}
