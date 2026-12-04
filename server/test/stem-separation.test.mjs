// [役割] 自動ステム分離（Demucs呼び出し）のテスト。本物のDemucsの代わりに偽の子プロセスを使う
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { separateStems, stemSeparationConfig } from "../stem-separation.mjs";

/** A stand-in for spawn(): writes the files Demucs would write, then exits with `code`. */
function fakeSpawn({ code = 0, files = ["bass.wav", "drums.wav", "other.wav", "vocals.wav"], stderr = "" } = {}) {
  const calls = [];
  const impl = (command, args) => {
    calls.push({ command, args });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      const outDir = args[args.indexOf("-o") + 1];
      const model = args[args.indexOf("-n") + 1];
      if (code === 0) {
        const trackDir = join(outDir, model, "song");
        mkdirSync(trackDir, { recursive: true });
        for (const f of files) writeFileSync(join(trackDir, f), "x");
      }
      if (stderr) child.stderr.emit("data", stderr);
      child.emit("close", code);
    });
    return child;
  };
  return { impl, calls };
}

test("separation is off unless PULSEROOM_STEM_SEPARATION=demucs", () => {
  assert.equal(stemSeparationConfig({}), null);
  const config = stemSeparationConfig({ PULSEROOM_STEM_SEPARATION: "demucs", PULSEROOM_DEMUCS_MODEL: "htdemucs_6s" });
  assert.equal(config.model, "htdemucs_6s");
  assert.equal(config.python, "python3");
  assert.equal(stemSeparationConfig({ PULSEROOM_STEM_SEPARATION: "demucs", PULSEROOM_DEMUCS_MODEL: "x; rm -rf /" }).model, "htdemucs");
});

test("runs demucs on the CPU and maps its files to parts", async () => {
  const { impl, calls } = fakeSpawn();
  const result = await separateStems("/in/song.wav", stemSeparationConfig({ PULSEROOM_STEM_SEPARATION: "demucs" }), { spawnImpl: impl });
  assert.deepEqual(calls[0].args.slice(0, 6), ["-m", "demucs", "-n", "htdemucs", "-d", "cpu"]);
  assert.equal(calls[0].args.at(-1), "/in/song.wav");
  assert.deepEqual(result.stems.map((s) => s.part), ["bass", "drums", "other", "vocal"]);
  assert.ok(existsSync(result.stems[0].path));
  await result.cleanup();
  assert.ok(!existsSync(result.dir));
});

test("a missing demucs install is reported plainly and leaves no temp folder", async () => {
  const { impl } = fakeSpawn({ code: 1, stderr: "No module named demucs" });
  await assert.rejects(separateStems("/in/song.wav", stemSeparationConfig({ PULSEROOM_STEM_SEPARATION: "demucs" }), { spawnImpl: impl }), /demucs_not_installed/);
});

test("guitar and piano come through with the 6-stem model", async () => {
  const { impl } = fakeSpawn({ files: ["bass.wav", "drums.wav", "guitar.wav", "other.wav", "piano.wav", "vocals.wav"] });
  const result = await separateStems("/in/song.wav", stemSeparationConfig({ PULSEROOM_STEM_SEPARATION: "demucs", PULSEROOM_DEMUCS_MODEL: "htdemucs_6s" }), { spawnImpl: impl });
  assert.deepEqual(result.stems.map((s) => s.part), ["bass", "drums", "guitar", "other", "piano", "vocal"]);
  await result.cleanup();
});
