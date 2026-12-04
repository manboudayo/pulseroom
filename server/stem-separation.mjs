// [役割] 自動ステム分離（Demucs）を子プロセスで実行し、パートごとのWAVの場所を返す。PULSEROOM_STEM_SEPARATION=demucs のときだけ使う
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Demucs output file name → PulseRoom stem part. */
export const DEMUCS_PARTS = Object.freeze({ drums: "drums", bass: "bass", vocals: "vocal", other: "other", guitar: "guitar", piano: "piano" });

/**
 * Settings from the environment, or null when separation is off (the default).
 *   PULSEROOM_STEM_SEPARATION=demucs   turn it on
 *   PULSEROOM_DEMUCS_PYTHON=python3    interpreter with `pip install demucs`
 *   PULSEROOM_DEMUCS_MODEL=htdemucs    model name (htdemucs_6s adds guitar / piano)
 *   PULSEROOM_DEMUCS_TIMEOUT_SEC=1800  give up after this long (CPU: about 1.5× the song)
 */
export function stemSeparationConfig(env = process.env) {
  if (String(env.PULSEROOM_STEM_SEPARATION ?? "").toLowerCase() !== "demucs") return null;
  const model = /^[A-Za-z0-9_]+$/.test(env.PULSEROOM_DEMUCS_MODEL ?? "") ? env.PULSEROOM_DEMUCS_MODEL : "htdemucs";
  const timeoutSec = Number(env.PULSEROOM_DEMUCS_TIMEOUT_SEC);
  return { python: env.PULSEROOM_DEMUCS_PYTHON || "python3", model, timeoutMs: (Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 1800) * 1000 };
}

/**
 * Separate `inputPath` into stems in a fresh temp folder.
 * Returns { model, dir, stems: [{ part, path }], cleanup } — call cleanup() when done.
 * Demucs keeps every stem sample-aligned with its input (same start, same length).
 */
export async function separateStems(inputPath, config, { spawnImpl = spawn } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-stems-"));
  const cleanup = () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  try {
    await run(spawnImpl, config.python, ["-m", "demucs", "-n", config.model, "-d", "cpu", "-o", dir, inputPath], config.timeoutMs);
    // Output layout: <dir>/<model>/<track name>/<stem>.wav
    const modelDir = join(dir, config.model);
    const tracks = (await readdir(modelDir, { withFileTypes: true })).filter((d) => d.isDirectory());
    if (tracks.length !== 1) throw new Error("demucs_output_missing");
    const trackDir = join(modelDir, tracks[0].name);
    const stems = [];
    for (const file of (await readdir(trackDir)).sort()) {
      const match = /^(\w+)\.wav$/.exec(file);
      const part = match ? DEMUCS_PARTS[match[1]] : undefined;
      if (part) stems.push({ part, path: join(trackDir, file) });
    }
    if (!stems.length) throw new Error("demucs_output_missing");
    return { model: config.model, dir, stems, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function run(spawnImpl, command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("demucs_timeout")); }, timeoutMs);
    child.on("error", (error) => { clearTimeout(timer); reject(new Error(error.code === "ENOENT" ? "demucs_not_installed" : error.message)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(/No module named demucs/.test(stderr) ? "demucs_not_installed" : `demucs_exit_${code}`));
    });
  });
}
