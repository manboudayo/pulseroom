// [役割] 開発用：拍子とテンポの正解が分かっている合成曲（音声＋正解の時間表）を作る
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 決定的な擬似乱数生成器 (Mulberry32)
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 拍子文字列のパースとスネア発音位置（0始まりの拍インデックス）の決定
function parseMeter(meterStr) {
  const match = /^(\d+)\/(\d+)$/.exec(meterStr.trim());
  if (!match) {
    throw new Error(`Invalid meter format: ${meterStr}`);
  }
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);

  if (denominator !== 4 && denominator !== 8) {
    throw new Error(`Unsupported denominator: ${denominator}. Only /4 and /8 are supported.`);
  }

  const snareBeats = new Set();

  if (denominator === 4) {
    // x/4 拍子は2拍目と4拍目にスネア（0始まりなのでインデックス 1 と 3）
    if (numerator >= 2) snareBeats.add(1);
    if (numerator >= 4) snareBeats.add(3);
  } else if (denominator === 8) {
    // x/8 拍子のグループ分け定義
    const groupingMap = {
      5: [2, 3],
      6: [3, 3],
      7: [2, 2, 3],
      9: [2, 2, 2, 3],
      12: [3, 3, 3, 3],
    };
    const groups = groupingMap[numerator] || (numerator % 3 === 0 ? Array(numerator / 3).fill(3) : [numerator]);
    let pos = 0;
    for (const g of groups) {
      snareBeats.add(pos);
      pos += g;
    }
  }

  return { numerator, denominator, snareBeats };
}

// 小節ごとの和音周波数 (C -> Am -> F -> G)
const CHORD_FREQS = [
  [261.625565, 329.627557, 391.995436], // C4, E4, G4
  [220.000000, 261.625565, 329.627557], // A3, C4, E4
  [174.614116, 220.000000, 261.625565], // F3, A3, C4
  [195.997718, 246.941651, 293.664768], // G3, B3, D4
];

// 合成音色ミックス用ヘルパー
function addKick(pcm, startSample, sampleRate) {
  const durationSamples = Math.floor(0.120 * sampleRate); // 120ms
  const endSample = Math.min(pcm.length, startSample + durationSamples);
  const freq = 60.0;
  for (let i = startSample; i < endSample; i++) {
    const t = (i - startSample) / sampleRate;
    const env = Math.exp(-t * 35.0);
    pcm[i] += 0.8 * env * Math.sin(2 * Math.PI * freq * t);
  }
}

function addChord(pcm, startSample, sampleRate, barIndex) {
  const durationSamples = Math.floor(0.400 * sampleRate); // 400ms
  const endSample = Math.min(pcm.length, startSample + durationSamples);
  const freqs = CHORD_FREQS[barIndex % CHORD_FREQS.length];
  for (let i = startSample; i < endSample; i++) {
    const t = (i - startSample) / sampleRate;
    const env = Math.exp(-t * 8.0);
    let sampleVal = 0;
    for (let f = 0; f < freqs.length; f++) {
      sampleVal += Math.sin(2 * Math.PI * freqs[f] * t);
    }
    pcm[i] += 0.25 * env * (sampleVal / freqs.length);
  }
}

function addHiHat(pcm, startSample, sampleRate, rng) {
  const durationSamples = Math.floor(0.030 * sampleRate); // 30ms
  const endSample = Math.min(pcm.length, startSample + durationSamples);
  for (let i = startSample; i < endSample; i++) {
    const t = (i - startSample) / sampleRate;
    const env = Math.exp(-t * 120.0);
    const noise = rng() * 2 - 1;
    pcm[i] += 0.2 * env * noise;
  }
}

function addSnare(pcm, startSample, sampleRate, rng) {
  const durationSamples = Math.floor(0.080 * sampleRate); // 80ms
  const endSample = Math.min(pcm.length, startSample + durationSamples);
  const freq = 200.0;
  for (let i = startSample; i < endSample; i++) {
    const t = (i - startSample) / sampleRate;
    const toneEnv = Math.exp(-t * 45.0);
    const noiseEnv = Math.exp(-t * 35.0);
    const tone = Math.sin(2 * Math.PI * freq * t) * toneEnv;
    const noise = (rng() * 2 - 1) * noiseEnv;
    pcm[i] += 0.45 * (0.5 * tone + 0.5 * noise);
  }
}

/**
 * 合成曲と正解データを生成する
 */
export function renderSong(plan, { sampleRate = 48000, seed = 1 } = {}) {
  if (!plan || !Array.isArray(plan.sections) || plan.sections.length === 0) {
    throw new Error('plan.sections must be a non-empty array');
  }

  const rng = createRng(seed);
  const beats = [];
  const bars = [];
  const meterSegments = [];
  const tempoSegments = [];
  const events = [];

  let currentTimeSec = 0;
  let globalBarIndex = 0;

  for (const section of plan.sections) {
    const { meter, bpm, bars: numBars, bpmEnd, eighthHats = false } = section;
    const { numerator, denominator, snareBeats } = parseMeter(meter);
    const effectiveBpmEnd = bpmEnd !== undefined && bpmEnd !== null ? bpmEnd : bpm;

    const totalPulsesInSection = numBars * numerator;
    const sectionStartSec = currentTimeSec;

    for (let k = 0; k < totalPulsesInSection; k++) {
      const barInSection = Math.floor(k / numerator);
      const beatInBar = k % numerator;
      const barIndex = globalBarIndex + barInSection;

      if (beatInBar === 0) {
        bars.push({
          startSec: currentTimeSec,
          endSec: 0, // 小節終了時に更新
          meter,
        });
      }

      beats.push({
        timeSec: currentTimeSec,
        bar: barIndex + 1, // 1始まり
        beatInBar: beatInBar + 1, // 1始まり
      });

      // eighthHats (x/4 only): an extra hi-hat halfway to the next beat, like most rock drumming.
      if (eighthHats && denominator === 4) {
        const nextBpm = totalPulsesInSection > 1 ? bpm + ((effectiveBpmEnd - bpm) * k) / (totalPulsesInSection - 1) : bpm;
        events.push({ timeSec: currentTimeSec + 30 / nextBpm, barIndex, beatInBar: -1, isBarHead: false, hasSnare: false });
      }
      events.push({
        timeSec: currentTimeSec,
        barIndex,
        beatInBar,
        isBarHead: beatInBar === 0,
        hasSnare: snareBeats.has(beatInBar),
      });

      // k番目のパルスのBPM計算
      const currentBpm =
        totalPulsesInSection > 1
          ? bpm + ((effectiveBpmEnd - bpm) * k) / (totalPulsesInSection - 1)
          : bpm;

      // 4分パルスなら 60/bpm、8分パルスなら 30/bpm
      const pulseDurationSec = (denominator === 4 ? 60 : 30) / currentBpm;
      currentTimeSec += pulseDurationSec;

      if (beatInBar === numerator - 1) {
        bars[bars.length - 1].endSec = currentTimeSec;
      }
    }

    const sectionEndSec = currentTimeSec;

    // 同じ拍子が連続する場合は meterSegments を結合
    const lastMeterSeg = meterSegments[meterSegments.length - 1];
    if (
      lastMeterSeg &&
      lastMeterSeg.numerator === numerator &&
      lastMeterSeg.denominator === denominator
    ) {
      lastMeterSeg.endSec = sectionEndSec;
    } else {
      meterSegments.push({
        startSec: sectionStartSec,
        endSec: sectionEndSec,
        numerator,
        denominator,
      });
    }

    tempoSegments.push({
      startSec: sectionStartSec,
      endSec: sectionEndSec,
      bpm,
      bpmEnd: effectiveBpmEnd,
    });

    globalBarIndex += numBars;
  }

  const durationSec = currentTimeSec;
  const totalSamples = Math.ceil(durationSec * sampleRate);
  const pcm = new Float32Array(totalSamples);

  // 各イベントの音声合成（発音順・イベント単位で乱数を消費して決定性を維持）
  for (const ev of events) {
    const startSample = Math.round(ev.timeSec * sampleRate);
    if (ev.isBarHead) {
      addKick(pcm, startSample, sampleRate);
      addChord(pcm, startSample, sampleRate, ev.barIndex);
    }
    addHiHat(pcm, startSample, sampleRate, rng);
    if (ev.hasSnare) {
      addSnare(pcm, startSample, sampleRate, rng);
    }
  }

  // 最大値が 0.9 になるように正規化
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const abs = Math.abs(pcm[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs > 0) {
    const gain = 0.9 / maxAbs;
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] *= gain;
    }
  }

  return {
    pcm,
    sampleRate,
    durationSec,
    truth: {
      beats,
      bars,
      meterSegments,
      tempoSegments,
    },
  };
}

/**
 * Float32Array のモノラルPCMを 16bit PCM WAV バッファに変換する
 */
export function encodeWav16Mono(pcm, sampleRate) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcm.length * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF header
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');

  // fmt chunk
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  // data chunk
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buffer.writeInt16LE(int16, 44 + i * 2);
  }

  return buffer;
}

// CLI エントリポイント
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const [, , planPath, outWavPath] = process.argv;
  if (!planPath || !outWavPath) {
    console.error('Usage: node server/tools/synth-song.mjs <plan.json> <out.wav>');
    process.exit(1);
  }

  const planRaw = fs.readFileSync(planPath, 'utf8');
  const plan = JSON.parse(planRaw);
  const { pcm, sampleRate, truth } = renderSong(plan);

  const wavBuffer = encodeWav16Mono(pcm, sampleRate);
  fs.writeFileSync(outWavPath, wavBuffer);

  const parsedOut = path.parse(outWavPath);
  const outTruthPath = path.join(parsedOut.dir, `${parsedOut.name}.truth.json`);
  fs.writeFileSync(outTruthPath, JSON.stringify(truth, null, 2), 'utf8');
}
