import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { alignLyricsToTranscript, buildCharTimeline, normalizeForAlignment, textSimilarity, transcribeAudioFile } from "../lyrics-align.mjs";

test("normalizeForAlignment folds Katakana to Hiragana and strips punctuation without touching originals", () => {
  assert.equal(normalizeForAlignment("サクラ、咲く！"), "さくら咲く");
  assert.equal(normalizeForAlignment("Hello, World! 123"), "helloworld123");
  assert.ok(textSimilarity(normalizeForAlignment("サクラ咲く"), normalizeForAlignment("さくら咲く")) === 1);
});

test("alignLyricsToTranscript aligns Japanese/English lines monotonically and preserves canonical text verbatim", () => {
  const lyricLines = [
    { id: "l1", text: "サクラ、咲く夜に！", startSec: null, endSec: null },
    { id: "l2", text: "走り出したメロディ", startSec: null, endSec: null },
    { id: "l3", text: "（間奏コーラス）", startSec: null, endSec: null },
    { id: "l4", text: "Hello Tomorrow, Shine Bright!", startSec: null, endSec: null },
  ];
  const transcription = {
    words: [
      { word: "さくら", start: 4.0, end: 5.2 },
      { word: "咲く", start: 5.2, end: 6.0 },
      { word: "夜に", start: 6.0, end: 7.4 },
      { word: "走り出した", start: 9.0, end: 11.2 },
      { word: "めろでぃ", start: 11.2, end: 12.8 },
      { word: "hello", start: 18.0, end: 18.8 },
      { word: "tomorrow", start: 18.8, end: 20.0 },
      { word: "shine", start: 20.1, end: 20.9 },
      { word: "bright", start: 20.9, end: 22.0 },
    ],
  };

  const aligned = alignLyricsToTranscript(lyricLines, transcription, { durationSec: 25 });
  assert.equal(aligned.lines.length, 4);
  // Canonical texts preserved verbatim
  assert.deepEqual(aligned.lines.map((l) => l.text), lyricLines.map((l) => l.text));
  assert.equal(aligned.lines[0].alignmentSource, "aligned");
  assert.ok(aligned.lines[0].startSec >= 3.9 && aligned.lines[0].startSec <= 4.3);
  assert.ok(aligned.lines[0].endSec >= 7.0 && aligned.lines[0].endSec <= 7.6);
  assert.equal(aligned.lines[1].alignmentSource, "aligned");
  assert.ok(aligned.lines[1].startSec >= 8.8 && aligned.lines[1].startSec <= 9.5);
  // Unmatched instrumental line gets interpolated cleanly between l2 and l4
  assert.equal(aligned.lines[2].alignmentSource, "interpolated");
  assert.ok(aligned.lines[2].startSec >= aligned.lines[1].endSec - 0.01);
  assert.ok(aligned.lines[2].endSec <= aligned.lines[3].startSec + 0.01);
  assert.equal(aligned.lines[3].alignmentSource, "aligned");
  assert.ok(aligned.lines[3].startSec >= 17.8 && aligned.lines[3].startSec <= 18.5);
  assert.ok(aligned.matchedCount >= 3);
});

test("buildCharTimeline falls back to segments[] when words[] is omitted", () => {
  const timeline = buildCharTimeline({
    segments: [{ text: "あいうえ", start: 1.0, end: 3.0 }],
  });
  assert.equal(timeline.length, 4);
  assert.equal(timeline[0].startSec, 1);
  assert.equal(timeline[3].endSec, 3);
});

test("transcribeAudioFile posts multipart form to /v1/audio/transcriptions with scribe_v2 and verbose_json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-stt-"));
  const filePath = join(dir, "vocal.wav");
  await writeFile(filePath, Buffer.from("RIFF-WAV-DATA"));
  let capturedUrl = "";
  let capturedModel = "";
  let capturedFormat = "";
  try {
    const result = await transcribeAudioFile({
      filePath,
      fileName: "vocal.wav",
      mimeType: "audio/wav",
      language: "ja",
      apiUrl: "https://api.manus.mock",
      apiKey: "secret-key",
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        assert.equal(init.headers.authorization, "Bearer secret-key");
        capturedModel = init.body.get("model");
        capturedFormat = init.body.get("response_format");
        return new Response(JSON.stringify({ text: "テスト", words: [{ word: "テスト", start: 0.5, end: 1.2 }] }), { status: 200 });
      },
    });
    assert.equal(capturedUrl, "https://api.manus.mock/v1/audio/transcriptions");
    assert.equal(capturedModel, "scribe_v2");
    assert.equal(capturedFormat, "verbose_json");
    assert.equal(result.words.length, 1);

    await assert.rejects(
      () => transcribeAudioFile({ filePath, apiUrl: "", apiKey: "" }),
      /speech_api_not_configured/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
