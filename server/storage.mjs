// Local-disk private storage. All access goes through this module so that it can be
// swapped for an object-storage implementation (S3/R2 etc.) without touching routes.
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

export function createLocalStorage(rootDir) {
  const root = resolve(rootDir);

  function resolveKey(key) {
    const absolute = resolve(root, key);
    if (absolute !== root && !absolute.startsWith(root + sep)) throw new Error("invalid_storage_key");
    return absolute;
  }

  return {
    keyFor(songId, assetId, name) { return join("uploads", songId, `${assetId}-${name}`); },

    // Streams the request body to a temp file and atomically renames on completion,
    // aborting as soon as maxBytes is exceeded so partial files are never exposed.
    async put(key, source, maxBytes) {
      const target = resolveKey(key);
      await mkdir(dirname(target), { recursive: true });
      const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      const out = createWriteStream(temp);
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
        await rename(temp, target);
      } catch (error) {
        out.destroy();
        await rm(temp, { force: true });
        throw error;
      }
      return { bytes: size };
    },

    absolutePath(key) { return resolveKey(key); },
    async size(key) { return (await stat(resolveKey(key))).size; },
    open(key, range) { return createReadStream(resolveKey(key), range); },
    async remove(key) { await rm(resolveKey(key), { force: true, maxRetries: 10, retryDelay: 80 }); },
    async removeSong(songId) { await rm(resolveKey(join("uploads", songId)), { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); },
  };
}
