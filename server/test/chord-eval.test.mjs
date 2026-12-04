import test from "node:test";
import assert from "node:assert/strict";

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeChordName, scoreChords } from "../tools/chord-eval.mjs";

test("完全一致なら accuracy は 1", () => {
  const estimated = [
    { name: "C", startSec: 0, endSec: 2 },
    { name: "G", startSec: 2, endSec: 4 },
  ];

  const reference = [
    { name: "C", startSec: 0, endSec: 2 },
    { name: "G", startSec: 2, endSec: 4 },
  ];

  const result = scoreChords(estimated, reference);

  assert.equal(result.accuracy, 1);
  assert.equal(result.comparedSec, 4);
  assert.deepEqual(result.confusion, []);
});

test("切り替わり位置が半分ずれている場合 accuracy は約 0.5", () => {
  const estimated = [
    { name: "C", startSec: 0, endSec: 1 },
    { name: "G", startSec: 1, endSec: 2 },
  ];

  const reference = [
    { name: "C", startSec: 0, endSec: 0.5 },
    { name: "G", startSec: 0.5, endSec: 1.5 },
    { name: "C", startSec: 1.5, endSec: 2 },
  ];

  const result = scoreChords(estimated, reference);

  assert.ok(Math.abs(result.accuracy - 0.5) < 0.01);
  assert.equal(result.comparedSec, 2);
});

test("コード名を正規化して比較する", () => {
  const estimated = [
    { name: "Am7", startSec: 0, endSec: 1 },
    { name: "Bb", startSec: 1, endSec: 2 },
    { name: "C/E", startSec: 2, endSec: 3 },
    { name: "Dbm", startSec: 3, endSec: 4 },
  ];

  const reference = [
    { name: "Am", startSec: 0, endSec: 1 },
    { name: "A#", startSec: 1, endSec: 2 },
    { name: "C", startSec: 2, endSec: 3 },
    { name: "C#m", startSec: 3, endSec: 4 },
  ];

  const result = scoreChords(estimated, reference);

  assert.equal(result.accuracy, 1);
  assert.equal(result.comparedSec, 4);
  assert.deepEqual(result.confusion, []);
});

test("ignoreN が true なら reference の N を比較対象から外す", () => {
  const estimated = [
    { name: "C", startSec: 0, endSec: 1 },
    { name: "G", startSec: 1, endSec: 2 },
  ];

  const reference = [
    { name: "N", startSec: 0, endSec: 1 },
    { name: "G", startSec: 1, endSec: 2 },
  ];

  const result = scoreChords(estimated, reference, {
    ignoreN: true,
  });

  assert.equal(result.accuracy, 1);
  assert.equal(result.comparedSec, 1);
  assert.deepEqual(result.confusion, []);
});

test("空配列でも例外を投げない", () => {
  const result = scoreChords([], []);

  assert.deepEqual(result, {
    accuracy: 0,
    comparedSec: 0,
    confusion: [],
  });

  const oneSideEmpty = scoreChords(
    [{ name: "C", startSec: 0, endSec: 1 }],
    [],
  );

  assert.equal(oneSideEmpty.accuracy, 0);
  assert.equal(oneSideEmpty.comparedSec, 0);
  assert.deepEqual(oneSideEmpty.confusion, []);
});

test("confusion は不一致秒数の多い順に並ぶ", () => {
  const estimated = [
    { name: "G", startSec: 0, endSec: 1 },
    { name: "C", startSec: 1, endSec: 2 },
    { name: "F", startSec: 2, endSec: 3 },
  ];

  const reference = [
    { name: "C", startSec: 0, endSec: 1 },
    { name: "G", startSec: 1, endSec: 2 },
    { name: "Am", startSec: 2, endSec: 3 },
  ];

  const result = scoreChords(estimated, reference, {
    hopSec: 0.05,
  });

  assert.equal(result.accuracy, 0);
  assert.equal(result.confusion.length, 3);

  assert.deepEqual(
    result.confusion.map((item) => item.reference),
    ["C", "G", "Am"],
  );

  assert.ok(
    result.confusion[0].sec >= result.confusion[1].sec,
  );

  assert.ok(
    result.confusion[1].sec >= result.confusion[2].sec,
  );
});


// --- Added in review ---

test("normalizeChordName: quality is case-sensitive and non-triad chords are excluded", () => {
  const cases = {
    CM7: "C", Cmaj7: "C", "CΔ7": "C", C6: "C", Cadd9: "C", C7: "C", "C7b9": "C", c: "C",
    Cm7: "Cm", "C-7": "Cm", CmM7: "Cm", "Cm(add9)": "Cm", Cmin: "Cm",
    "B♭": "A#", Gb: "F#", "Dbm/Ab": "C#m", Cb: "B",
    Cdim: "X", Cdim7: "X", Caug: "X", "C+": "X", Csus4: "X", C7sus4: "X", C5: "X", Am7b5: "X", "Cø": "X", "C7#5": "X", H: "X", "": "X",
    N: "N", "N.C.": "N",
  };
  for (const [label, expected] of Object.entries(cases)) assert.equal(normalizeChordName(label), expected, label);
});

test("boundaries exactly on the sampling grid are not double-counted", () => {
  const result = scoreChords([{ name: "C", startSec: 0, endSec: 1 }], [{ name: "C", startSec: 0, endSec: 0.3 }, { name: "G", startSec: 0.3, endSec: 1 }], { hopSec: 0.1 });
  assert.equal(result.comparedSec, 1);
  assert.ok(Math.abs(result.accuracy - 0.3) < 1e-9);
});

const cli = fileURLToPath(new URL("../tools/chord-eval.mjs", import.meta.url));
const hasFfmpeg = spawnSync(process.env.PULSEROOM_FFMPEG_PATH || "ffmpeg", ["-version"]).status === 0;

test("CLI: missing files exit with code 1 and a message", () => {
  const run = spawnSync(process.execPath, [cli, "/no/such/audio.wav", "/no/such/ref.json"], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /見つかりません/);
});

test("CLI: end to end with ffmpeg on a synthesized C-G-Am-F file", { skip: !hasFfmpeg && "ffmpeg not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "chord-eval-"));
  try {
    const sampleRate = 22050;
    const chords = [[261.6256, 329.6276, 391.9954], [195.9977, 246.9417, 293.6648], [220, 261.6256, 329.6276], [174.6141, 220, 261.6256]];
    const samples = new Int16Array(sampleRate * 8);
    for (let i = 0; i < samples.length; i += 1) {
      const frequencies = chords[Math.floor(i / (sampleRate * 2))];
      let value = 0;
      for (const f of frequencies) value += Math.sin((2 * Math.PI * f * i) / sampleRate);
      samples[i] = Math.round((value / 3) * 0.6 * 32767);
    }
    const header = Buffer.alloc(44);
    header.write("RIFF", 0); header.writeUInt32LE(36 + samples.byteLength, 4); header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write("data", 36); header.writeUInt32LE(samples.byteLength, 40);
    writeFileSync(join(dir, "song.wav"), Buffer.concat([header, Buffer.from(samples.buffer)]));
    writeFileSync(join(dir, "ref.json"), JSON.stringify({ chords: [{ name: "C", startSec: 0, endSec: 2 }, { name: "G", startSec: 2, endSec: 4 }, { name: "Am7", startSec: 4, endSec: 6 }, { name: "Fmaj7", startSec: 6, endSec: 8 }] }));
    const run = spawnSync(process.execPath, [cli, join(dir, "song.wav"), join(dir, "ref.json")], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const accuracy = Number(run.stdout.match(/正解率: ([\d.]+)%/)?.[1]);
    assert.ok(accuracy > 95, run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
