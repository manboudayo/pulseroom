// [役割] 1曲ごとの排他ロック（同時アップロード・YouTube取込・削除の衝突を防ぐ）
// Per-song async mutex so concurrent uploads, YouTube imports and deletes
// cannot race on per-song / total quota calculations or asset replacement.
const chains = new Map();

export function withSongLock(songId, task) {
  const key = String(songId || "global");
  const previous = chains.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  chains.set(key, tail);

  return previous.then(async () => {
    try {
      return await task();
    } finally {
      release();
      if (chains.get(key) === tail) chains.delete(key);
    }
  });
}
