// [役割] 開発用コマンド：コード推定の正解率を測る（node server/tools/chord-eval.mjs 音源 正解.json）
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { estimateChords } from "../chord-estimation.mjs";

const DEFAULT_SAMPLE_RATE = 22050;
const DEFAULT_HOP_SEC = 0.05;

const SHARP_NAMES = [
  "C", "C#", "D", "D#", "E", "F",
  "F#", "G", "G#", "A", "A#", "B",
];

const NOTE_TO_SEMITONE = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  "E#": 5,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
  Cb: 11,
  "B#": 0,
};

// Reduce a chord label to root + major/minor ("Am7" → "Am", "Bb" → "A#", "C/E" → "C").
// Labels whose triad is not plain major/minor (dim, aug, sus, power chords, b5/#5) become "X" and are not compared.
// Case matters for the quality: "CM7" is C major seventh, "Cm7" is C minor seventh.
export function normalizeChordName(name) {
  if (typeof name !== "string") return "X";
  const trimmed = name.trim().replace(/♯/g, "#").replace(/♭/g, "b");
  if (!trimmed) return "X";
  if (trimmed.toUpperCase() === "N" || trimmed.toUpperCase() === "N.C.") return "N";

  const chordPart = trimmed.split("/")[0].trim(); // slash bass is ignored
  const match = chordPart.match(/^([A-Ga-g])([#b]?)(.*)$/);
  if (!match) return "X";

  const semitone = NOTE_TO_SEMITONE[`${match[1].toUpperCase()}${match[2]}`];
  if (semitone === undefined) return "X";

  const suffix = match[3].replace(/[()\s]/g, "");
  if (/dim|°|ø|aug|\+|sus|^5$|^o|[#b]5/i.test(suffix)) return "X";

  // Minor: "m", "min", "-" (but not "maj"); "mM7"/"mMaj7" stays minor.
  const minorMatch = suffix.match(/^(?:min|m(?!aj)|-)/);
  const rest = minorMatch ? suffix.slice(minorMatch[0].length) : suffix;
  const extensions = /^(?:maj|Maj|M|Δ)?(?:6|7|9|11|13|69|6\/9)?(?:add(?:2|4|9|11|13))*(?:[#b](?:9|11|13))*$/;
  if (!extensions.test(rest)) return "X";

  const rootName = SHARP_NAMES[semitone];
  return minorMatch ? `${rootName}m` : rootName;
}

function prepareSegments(segments) {
  if (!Array.isArray(segments)) return [];

  return segments
    .filter((segment) => {
      return (
        segment &&
        typeof segment === "object" &&
        Number.isFinite(segment.startSec) &&
        Number.isFinite(segment.endSec) &&
        segment.endSec > segment.startSec
      );
    })
    .map((segment) => ({
      name: normalizeChordName(segment.name),
      startSec: segment.startSec,
      endSec: segment.endSec,
    }))
    .sort((a, b) => a.startSec - b.startSec);
}

function findSegmentAt(segments, timeSec, previousIndex) {
  let index = previousIndex;

  while (
    index < segments.length &&
    segments[index].endSec <= timeSec
  ) {
    index += 1;
  }

  if (index >= segments.length) {
    return { segment: null, index };
  }

  const segment = segments[index];

  if (
    segment.startSec <= timeSec &&
    timeSec < segment.endSec
  ) {
    return { segment, index };
  }

  return { segment: null, index };
}

/**
 * Compare estimated chord segments against manually prepared reference
 * segments by sampling the timeline at a fixed interval.
 *
 * @param {Array<{name: string, startSec: number, endSec: number}>} estimated
 * @param {Array<{name: string, startSec: number, endSec: number}>} reference
 * @param {{hopSec?: number, ignoreN?: boolean}} options
 * @returns {{
 *   accuracy: number,
 *   comparedSec: number,
 *   confusion: Array<{reference: string, estimated: string, sec: number}>
 * }}
 */
export function scoreChords(
  estimated,
  reference,
  { hopSec = DEFAULT_HOP_SEC, ignoreN = true } = {},
) {
  if (!Number.isFinite(hopSec) || hopSec <= 0) {
    throw new RangeError("hopSec must be a positive finite number.");
  }

  const estimatedSegments = prepareSegments(estimated);
  const referenceSegments = prepareSegments(reference);

  if (
    estimatedSegments.length === 0 ||
    referenceSegments.length === 0
  ) {
    return {
      accuracy: 0,
      comparedSec: 0,
      confusion: [],
    };
  }

  const startSec = Math.min(
    estimatedSegments[0].startSec,
    referenceSegments[0].startSec,
  );

  const endSec = Math.max(
    estimatedSegments[estimatedSegments.length - 1].endSec,
    referenceSegments[referenceSegments.length - 1].endSec,
  );

  let estimatedIndex = 0;
  let referenceIndex = 0;

  // Count samples as integers (each worth hopSec) so totals do not drift with floating-point accumulation.
  let comparedSteps = 0;
  let matchedSteps = 0;
  const confusionMap = new Map();
  const steps = Math.ceil((endSec - startSec) / hopSec - 1e-9);

  for (let step = 0; step < steps; step += 1) {
    // Sample the middle of each hop so a boundary exactly on a grid point is not double-counted.
    const timeSec = startSec + (step + 0.5) * hopSec;
    if (timeSec >= endSec) break;

    const estimatedResult = findSegmentAt(estimatedSegments, timeSec, estimatedIndex);
    const referenceResult = findSegmentAt(referenceSegments, timeSec, referenceIndex);
    estimatedIndex = estimatedResult.index;
    referenceIndex = referenceResult.index;

    const estimatedSegment = estimatedResult.segment;
    const referenceSegment = referenceResult.segment;
    if (!estimatedSegment || !referenceSegment) continue;

    const estimatedName = estimatedSegment.name;
    const referenceName = referenceSegment.name;
    if (estimatedName === "X" || referenceName === "X") continue; // unknown labels are not compared
    if (ignoreN && referenceName === "N") continue;

    comparedSteps += 1;
    if (estimatedName === referenceName) {
      matchedSteps += 1;
      continue;
    }

    const key = `${referenceName}\u0000${estimatedName}`;
    const existing = confusionMap.get(key);
    if (existing) existing.steps += 1;
    else confusionMap.set(key, { reference: referenceName, estimated: estimatedName, steps: 1 });
  }

  const comparedSec = comparedSteps * hopSec;
  const confusion = [...confusionMap.values()]
    .sort((a, b) => b.steps - a.steps)
    .map(({ reference, estimated, steps: count }) => ({ reference, estimated, sec: Number((count * hopSec).toFixed(6)) }));

  return {
    accuracy:
      comparedSec > 0
        ? matchedSteps / comparedSteps
        : 0,
    comparedSec: Number(comparedSec.toFixed(6)),
    confusion,
  };
}

function printUsage() {
  console.error(
    "Usage: node server/tools/chord-eval.mjs <audio-file> <reference.json>",
  );
}

function loadReference(referencePath) {
  let parsed;

  try {
    parsed = JSON.parse(readFileSync(referencePath, "utf8"));
  } catch (error) {
    throw new Error(
      `正解JSONを読み込めません: ${referencePath}\n${error.message}`,
    );
  }

  if (!parsed || !Array.isArray(parsed.chords)) {
    throw new Error(
      '正解JSONの形式が不正です。{ "chords": [...] } が必要です。',
    );
  }

  return parsed.chords;
}

function decodeFloat32LE(buffer) {
  if (buffer.length % 4 !== 0) {
    throw new Error(
      "FFmpegから返されたPCMデータのサイズが不正です。",
    );
  }

  const sampleCount = buffer.length / 4;
  const pcm = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i += 1) {
    pcm[i] = buffer.readFloatLE(i * 4);
  }

  return pcm;
}

function convertAudioToPcm(audioPath) {
  const ffmpegPath =
    process.env.PULSEROOM_FFMPEG_PATH || "ffmpeg";

  const result = spawnSync(
    ffmpegPath,
    [
      "-v",
      "error",
      "-i",
      audioPath,
      "-f",
      "f32le",
      "-acodec",
      "pcm_f32le",
      "-ar",
      String(DEFAULT_SAMPLE_RATE),
      "-ac",
      "1",
      "pipe:1",
    ],
    {
      encoding: null,
      maxBuffer: 1024 * 1024 * 1024,
      windowsHide: true,
    },
  );

  if (result.error) {
    if (result.error.code === "ENOENT") {
      throw new Error(
        `FFmpegが見つかりません: ${ffmpegPath}\n` +
        "FFmpegをインストールするか、PULSEROOM_FFMPEG_PATHを設定してください。",
      );
    }

    throw new Error(`FFmpegの起動に失敗しました: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const detail = result.stderr
      ? result.stderr.toString("utf8").trim()
      : "";

    throw new Error(
      `FFmpegで音声を変換できませんでした。${detail}`,
    );
  }

  if (!result.stdout || result.stdout.length === 0) {
    throw new Error(
      "FFmpegから音声データが返されませんでした。",
    );
  }

  return decodeFloat32LE(result.stdout);
}

function printResults(result) {
  console.log("\nコード推定の評価結果");
  console.log("------------------------------");
  console.log(`正解率: ${(result.accuracy * 100).toFixed(2)}%`);
  console.log(`比較対象時間: ${result.comparedSec.toFixed(2)} 秒`);

  if (result.confusion.length === 0) {
    console.log("\n不一致はありません。");
    return;
  }

  console.log("\n不一致の内訳（秒数の多い順）");

  console.table(
    result.confusion.map((item) => ({
      正解: item.reference,
      推定: item.estimated,
      秒数: item.sec.toFixed(2),
    })),
  );
}

async function main() {
  const [, , audioPath, referencePath] = process.argv;

  if (!audioPath || !referencePath) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (!existsSync(audioPath)) {
    throw new Error(`音声ファイルが見つかりません: ${audioPath}`);
  }

  if (!existsSync(referencePath)) {
    throw new Error(`正解JSONファイルが見つかりません: ${referencePath}`);
  }

  const absoluteAudioPath = path.resolve(audioPath);
  const absoluteReferencePath = path.resolve(referencePath);

  const reference = loadReference(absoluteReferencePath);
  const pcm = convertAudioToPcm(absoluteAudioPath);

  const estimated = estimateChords(
    pcm,
    DEFAULT_SAMPLE_RATE,
  );

  const result = scoreChords(estimated, reference);

  printResults(result);
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error) => {
    console.error(`エラー: ${error.message}`);
    process.exitCode = 1;
  });
}

