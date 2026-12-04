// [役割] 自動ステム分離のつなぎ役：分離 → 解析用の音源に変える → 練習用にAACで保存。worker.mjs から runAutoStems を1回呼ぶだけ
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { separateStems } from "./stem-separation.mjs";

/** One saved separated stem, as stored in `song.autoStems` (the client sees it without storageKey). */
/**
 * @typedef {object} AutoStemRecord
 * @property {string} id
 * @property {string} name            e.g. "auto-drums.m4a"
 * @property {"auto_stem"} kind
 * @property {string} part            drums | bass | vocal | other | guitar | piano
 * @property {"audio/mp4"} mimeType
 * @property {number} bytes
 * @property {string} storageKey
 * @property {string} model           Demucs model name
 * @property {string} sourceAssetId   the main audio it was split from
 * @property {string} createdAt       ISO time
 */

/** Largest single separated stem we store (AAC 128 kbps is ~1 MB per minute). */
export const AUTO_STEM_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Split the main audio, turn each part the user did not upload into a rhythm source, and save
 * every part for playback. Never throws: problems come back as Japanese warnings.
 *
 * @param {object} args
 * @param {string} args.mainPath                    main audio on local disk
 * @param {{python:string, model:string, timeoutMs:number}} args.config   from stemSeparationConfig()
 * @param {Set<string>} args.uploadedParts          parts with an uploaded stem (those win for analysis)
 * @param {(path:string) => Promise<object>} args.decode   file → rhythm source fields (envelope, frameSec, fine, fineHopSec)
 * @param {(stem:{part:string,path:string}, dir:string, model:string) => Promise<AutoStemRecord>} [args.save]  omit to skip saving
 * @param {(stored:AutoStemRecord[]) => Promise<void>} [args.discard]   undo saves after a later failure
 * @param {typeof separateStems} [args.separate]
 * @returns {Promise<{ sources: object[], summary: {model:string, parts:string[], seconds:number} | null, stored: AutoStemRecord[] | null, warnings: string[] }>}
 */
export async function runAutoStems({ mainPath, config, uploadedParts, decode, save, discard = async () => {}, separate = separateStems }) {
  const warnings = [];
  const sources = [];
  let summary = null;
  let stored = null;
  const startedAt = Date.now();
  let separated = null;
  try {
    separated = await separate(mainPath, config);
    const used = [];
    for (const stem of separated.stems) {
      if (uploadedParts.has(stem.part)) continue;
      sources.push({ label: stem.part, ...(await decode(stem.path)) });
      used.push(stem.part);
    }
    summary = { model: separated.model, parts: used, seconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)) };
    if (save) {
      const saved = [];
      try {
        for (const stem of separated.stems) saved.push(await save(stem, separated.dir, separated.model));
        stored = saved;
      } catch (error) {
        await discard(saved);
        warnings.push(`分離したステムの保存に失敗しました（${reason(error)}）`);
      }
    }
  } catch (error) {
    warnings.push(`自動ステム分離に失敗しました（${reason(error)}）`);
  } finally {
    await separated?.cleanup?.();
  }
  return { sources, summary, stored, warnings };
}

/**
 * The usual `save` for runAutoStems: AAC 128 kbps, stored next to the song's other files.
 * `remainingBytes()` is asked before each file so the song's storage quota holds.
 */
export function createAutoStemSaver({ storage, ffmpegPath = "ffmpeg", songId, sourceAssetId, remainingBytes = () => Infinity, now = () => new Date().toISOString() }) {
  return async (stem, dir, model) => {
    const id = randomUUID();
    const name = `auto-${stem.part}.m4a`;
    const encoded = join(dir, `${id}.m4a`);
    await new Promise((resolve, reject) => {
      execFile(ffmpegPath, ["-v", "error", "-y", "-i", stem.path, "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", encoded], { timeout: 10 * 60 * 1000 }, (error) => (error ? reject(new Error("stem_encode_failed")) : resolve()));
    });
    const limit = Math.min(AUTO_STEM_MAX_BYTES, remainingBytes());
    if (!(limit > 0)) throw new Error("storage_quota_exceeded");
    const storageKey = storage.keyFor(songId, id, name);
    const { bytes } = await storage.put(storageKey, createReadStream(encoded), limit, "audio/mp4");
    return { id, name, kind: "auto_stem", part: stem.part, mimeType: "audio/mp4", bytes, storageKey, model, sourceAssetId, createdAt: now() };
  };
}

/** Delete saved stems (best effort). */
export async function removeAutoStems(storage, list) {
  for (const item of list ?? []) if (item?.storageKey) await storage.remove(item.storageKey).catch(() => undefined);
}

const reason = (error) => (error instanceof Error ? error.message : "unknown_error");
