import test from "node:test";
import assert from "node:assert/strict";
import {
  computeChroma,
  estimateChords,
} from "../chord-estimation.mjs";

const CHORDS = [
  {
    name: "C",
    frequencies: [261.6256, 329.6276, 391.9954],
  },
  {
    name: "G",
    frequencies: [195.9977, 246.9417, 293.6648],
  },
  {
    name: "Am",
    frequencies: [220, 261.6256, 329.6276],
  },
  {
    name: "F",
    frequencies: [174.6141, 220, 261.6256],
  },
];

function makeChordProgression(sampleRate, secondsPerChord = 2) {
  const samplesPerChord = Math.round(sampleRate * secondsPerChord);
  const pcm = new Float32Array(samplesPerChord * CHORDS.length);

  CHORDS.forEach((chord, chordIndex) => {
    for (let i = 0; i < samplesPerChord; i += 1) {
      const time = i / sampleRate;
      let sample = 0;

      for (const frequency of chord.frequencies) {
        sample +=
          Math.sin(2 * Math.PI * frequency * time) /
          chord.frequencies.length;
      }

      pcm[chordIndex * samplesPerChord + i] = sample * 0.7;
    }
  });

  return pcm;
}

function assertProgression(result) {
  assert.deepEqual(
    result.map((segment) => segment.name),
    ["C", "G", "Am", "F"],
  );

  const expectedBoundaries = [0, 2, 4, 6, 8];

  assert.ok(
    Math.abs(result[0].startSec - expectedBoundaries[0]) <= 0.3,
  );

  for (let i = 0; i < result.length; i += 1) {
    assert.ok(
      Math.abs(result[i].endSec - expectedBoundaries[i + 1]) <= 0.3,
    );

    assert.ok(result[i].confidence >= 0);
    assert.ok(result[i].confidence <= 1);
  }
}

for (const sampleRate of [22050, 48000]) {
  test(`estimates C → G → Am → F at ${sampleRate} Hz`, () => {
    const pcm = makeChordProgression(sampleRate);
    const result = estimateChords(pcm, sampleRate);

    assertProgression(result);
  });
}

test("silence is classified as N", () => {
  const pcm = new Float32Array(22050 * 2);
  const result = estimateChords(pcm, 22050);

  assert.ok(
    result.length === 0 ||
    result.every((segment) => segment.name === "N"),
  );
});

test("beat aggregation preserves the chord progression", () => {
  const sampleRate = 22050;
  const pcm = makeChordProgression(sampleRate);

  const beats = Array.from(
    { length: 17 },
    (_, index) => ({
      timeSec: index * 0.5,
    }),
  );

  const result = estimateChords(pcm, sampleRate, { beats });

  assertProgression(result);
});

test("empty, NaN and invalid sample-rate inputs do not throw", () => {
  assert.doesNotThrow(() =>
    estimateChords(new Float32Array(0), 44100)
  );

  assert.deepEqual(
    estimateChords(new Float32Array(0), 44100),
    [],
  );

  assert.deepEqual(
    estimateChords(
      new Float32Array([0, Number.NaN]),
      44100,
    ),
    [],
  );

  assert.deepEqual(
    estimateChords(new Float32Array([0, 1]), 0),
    [],
  );

  assert.deepEqual(
    computeChroma(new Float32Array([0, 1]), 0).frames,
    [],
  );
});

test("computeChroma returns normalized 12-dimensional vectors", () => {
  const pcm = makeChordProgression(22050);
  const result = computeChroma(pcm, 22050);

  assert.ok(result.frames.length > 0);
  assert.equal(result.frames[0].length, 12);

  for (const frame of result.frames) {
    const sum = frame.reduce(
      (total, value) => total + value,
      0,
    );

    assert.ok(
      Math.abs(sum - 1) < 1e-8 || sum === 0,
    );
  }
});

// --- Added in review: harder signals and segment post-processing ---

// Harmonics (sawtooth-like, 6 partials) plus seeded noise: closer to a real instrument than pure sines.
function makeRichChord(sampleRate, frequencies, seconds, seed = 1) {
  const pcm = new Float32Array(Math.round(sampleRate * seconds));
  let state = seed;
  const noise = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 - 0.5; };
  for (let i = 0; i < pcm.length; i += 1) {
    const time = i / sampleRate;
    let sample = 0;
    for (const frequency of frequencies) {
      for (let harmonic = 1; harmonic <= 6; harmonic += 1) sample += Math.sin(2 * Math.PI * frequency * harmonic * time) / harmonic;
    }
    pcm[i] = sample * 0.15 + noise() * 0.05;
  }
  return pcm;
}
const concat = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const freqs = Object.fromEntries(CHORDS.map((chord) => [chord.name, chord.frequencies]));

test("harmonics and noise: progression and boundaries within ±0.15 s", () => {
  const sampleRate = 22050;
  const pcm = concat(...["C", "G", "Am", "F"].map((name, i) => makeRichChord(sampleRate, freqs[name], 2, i + 1)));
  const result = estimateChords(pcm, sampleRate);
  assert.deepEqual(result.map((s) => s.name), ["C", "G", "Am", "F"]);
  result.slice(0, -1).forEach((segment, i) => assert.ok(Math.abs(segment.endSec - 2 * (i + 1)) <= 0.15, `boundary ${i}: ${segment.endSec}`));
  assert.equal(result[0].startSec, 0);
  assert.ok(Math.abs(result.at(-1).endSec - 8) < 1e-9, "last segment reaches the end of the audio");
});

test("a silent gap between chords becomes N", () => {
  const sampleRate = 22050;
  const pcm = concat(makeRichChord(sampleRate, freqs.C, 2), new Float32Array(sampleRate * 2), makeRichChord(sampleRate, freqs.G, 2, 7));
  assert.deepEqual(estimateChords(pcm, sampleRate).map((s) => s.name), ["C", "N", "G"]);
});

test("a segment shorter than minSegmentSec is absorbed and same-name neighbours are joined", () => {
  const sampleRate = 22050;
  const pcm = concat(makeRichChord(sampleRate, freqs.C, 2), makeRichChord(sampleRate, freqs.G, 0.25, 3), makeRichChord(sampleRate, freqs.C, 2, 5));
  const result = estimateChords(pcm, sampleRate, { minSegmentSec: 1 });
  assert.deepEqual(result.map((s) => s.name), ["C"]);
  assert.ok(Math.abs(result[0].endSec - pcm.length / sampleRate) < 1e-9);
});

test("segments are contiguous and confidence tracks template similarity", () => {
  const sampleRate = 22050;
  const result = estimateChords(makeChordProgression(sampleRate), sampleRate);
  for (let i = 1; i < result.length; i += 1) assert.ok(Math.abs(result[i].startSec - result[i - 1].endSec) < 1e-9, "no gaps or overlaps");
  for (const segment of result) assert.ok(segment.confidence > 0.8, `${segment.name}: ${segment.confidence}`);
});
