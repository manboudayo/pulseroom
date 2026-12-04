// [役割] 曲とジョブの保存先を選ぶ（DATABASE_URL あり → MySQL、なし → JSONファイル）
// Persistence layer: Managed MySQL when DATABASE_URL is configured, JSON-file fallback for local/tests.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createMySqlStore } from "./mysql-store.mjs";

export function createStore(dataFile) {
  const data = { songs: [], jobs: [] };
  let writeQueue = Promise.resolve();

  return {
    kind: "json",
    data,
    async load() {
      try {
        const parsed = JSON.parse(await readFile(dataFile, "utf8"));
        data.songs = Array.isArray(parsed.songs) ? parsed.songs : [];
        data.jobs = Array.isArray(parsed.jobs) ? parsed.jobs : [];
      } catch {
        data.songs = []; data.jobs = [];
      }
    },
    persist() {
      writeQueue = writeQueue.then(async () => {
        await mkdir(dirname(dataFile), { recursive: true });
        const temp = `${dataFile}.${process.pid}.tmp`;
        await writeFile(temp, JSON.stringify(data, null, 2), "utf8");
        await rename(temp, dataFile);
      });
      return writeQueue;
    },
    async close() {
      await writeQueue.catch(() => undefined);
    },
  };
}

export function createConfiguredStore({ dataFile, databaseUrl }) {
  if (databaseUrl && String(databaseUrl).trim()) {
    return createMySqlStore(String(databaseUrl).trim());
  }
  return createStore(dataFile);
}

// storageKey is a server-side path and must never leave the API.
export function publicAsset(asset) { const { storageKey: _storageKey, ...rest } = asset; return rest; }
export function publicSong(song) {
  return { ...song, assets: (song.assets ?? []).map(publicAsset), stems: (song.stems ?? []).map(publicAsset), autoStems: (song.autoStems ?? []).map(publicAsset), analysisJobId: song.analysisJobId ?? null };
}
export function songBytes(song) { return [...(song.assets ?? []), ...(song.stems ?? []), ...(song.autoStems ?? [])].reduce((sum, asset) => sum + (Number(asset.bytes) || 0), 0); }
export function totalBytes(data) { return data.songs.reduce((sum, song) => sum + songBytes(song), 0); }
export function findAsset(song, assetId) {
  return (song.assets ?? []).find((item) => item.id === assetId) ?? (song.stems ?? []).find((item) => item.id === assetId) ?? (song.autoStems ?? []).find((item) => item.id === assetId) ?? null;
}
