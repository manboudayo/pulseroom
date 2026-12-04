// [役割] 音からコードを推定する計算（クロマ → 24種のテンプレート → Viterbi で平滑化）
// Chord candidates from audio: chroma (Hann + radix-2 FFT) → 24 major/minor templates + "N" → Viterbi smoothing.
// Pure functions, Node.js standard library only. Output is a candidate list for user review, not a transcription.
const PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const A4 = 440;
const MIN_FREQ = 55;
const MAX_FREQ = 2000;
const EPSILON = 1e-12;

function isValidAudio(pcm, sampleRate) {
  return (
    (pcm instanceof Float32Array || Array.isArray(pcm)) &&
    pcm.length > 0 &&
    Number.isFinite(sampleRate) &&
    sampleRate > 0 &&
    allFinite(pcm)
  );
}

// A plain loop: Array.from() on a 5-minute 48 kHz buffer would copy 14M samples just to validate them.
function allFinite(pcm) {
  for (let i = 0; i < pcm.length; i += 1) {
    if (!Number.isFinite(pcm[i])) return false;
  }
  return true;
}

const hannCache = new Map();
function hannWindow(size) {
  let window = hannCache.get(size);
  if (!window) {
    window = new Float64Array(size);
    for (let i = 0; i < size; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
    hannCache.set(size, window);
  }
  return window;
}

function isPowerOfTwo(value) {
  return Number.isInteger(value) && value >= 2 && (value & (value - 1)) === 0;
}

function fft(real, imag) {
  const n = real.length;
  let j = 0;

  // Bit-reversal permutation
  for (let i = 1; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }

  // Iterative radix-2 Cooley-Tukey FFT
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angle = (-2 * Math.PI) / size;
    const stepReal = Math.cos(angle);
    const stepImag = Math.sin(angle);

    for (let start = 0; start < n; start += size) {
      let wr = 1;
      let wi = 0;

      for (let k = 0; k < half; k += 1) {
        const even = start + k;
        const odd = even + half;

        const tr = wr * real[odd] - wi * imag[odd];
        const ti = wr * imag[odd] + wi * real[odd];

        real[odd] = real[even] - tr;
        imag[odd] = imag[even] - ti;
        real[even] += tr;
        imag[even] += ti;

        const nextWr = wr * stepReal - wi * stepImag;
        wi = wr * stepImag + wi * stepReal;
        wr = nextWr;
      }
    }
  }
}

function chromaForFrame(pcm, offset, frameSize, sampleRate) {
  const real = new Float64Array(frameSize);
  const imag = new Float64Array(frameSize);
  const window = hannWindow(frameSize);
  let windowEnergy = 0;

  for (let i = 0; i < frameSize; i += 1) {
    const sample = offset + i < pcm.length ? pcm[offset + i] : 0;
    real[i] = sample * window[i];
    windowEnergy += Math.abs(real[i]);
  }

  const chroma = new Array(12).fill(0);

  if (windowEnergy <= EPSILON) {
    return chroma;
  }

  fft(real, imag);

  const binHz = sampleRate / frameSize;

  for (let bin = 1; bin <= frameSize / 2; bin += 1) {
    const frequency = bin * binHz;

    if (frequency < MIN_FREQ || frequency > MAX_FREQ) {
      continue;
    }

    const magnitude = Math.hypot(real[bin], imag[bin]);

    if (magnitude <= EPSILON) {
      continue;
    }

    const midi = 69 + 12 * Math.log2(frequency / A4);
    const pitchClass = ((Math.round(midi) % 12) + 12) % 12;

    chroma[pitchClass] += magnitude;
  }

  const total = chroma.reduce((sum, value) => sum + value, 0);

  if (total > EPSILON) {
    for (let i = 0; i < 12; i += 1) {
      chroma[i] /= total;
    }
  }

  return chroma;
}

export function computeChroma(
  pcm,
  sampleRate,
  { frameSize = 4096, hopSize = 2048 } = {},
) {
  if (
    !isValidAudio(pcm, sampleRate) ||
    !isPowerOfTwo(frameSize) ||
    !Number.isInteger(hopSize) ||
    hopSize < 1
  ) {
    return { frames: [], frameSec: 0, centerOffsetSec: 0 };
  }

  const frames = [];
  const lastStart = Math.max(0, pcm.length - frameSize);

  for (let offset = 0; offset <= lastStart; offset += hopSize) {
    frames.push(chromaForFrame(pcm, offset, frameSize, sampleRate));
  }

  if (frames.length === 0) {
    frames.push(chromaForFrame(pcm, 0, frameSize, sampleRate));
  }

  return {
    frames,
    frameSec: hopSize / sampleRate,
    // Frame i covers samples [i*hop, i*hop+frameSize); its centre is what a frame "means" in time.
    centerOffsetSec: Math.min(frameSize, pcm.length) / 2 / sampleRate,
  };
}

function buildChordTemplates() {
  const templates = [];

  for (let root = 0; root < 12; root += 1) {
    for (const [suffix, intervals] of [
      ["", [0, 4, 7]],
      ["m", [0, 3, 7]],
    ]) {
      const vector = new Array(12).fill(0);

      for (const interval of intervals) {
        vector[(root + interval) % 12] = 1 / Math.sqrt(3);
      }

      templates.push({
        name: `${PITCH_CLASSES[root]}${suffix}`,
        vector,
      });
    }
  }

  templates.push({
    name: "N",
    vector: new Array(12).fill(0),
  });

  return templates;
}

const CHORD_TEMPLATES = buildChordTemplates();

function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < 12; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA <= EPSILON || normB <= EPSILON) {
    return 0;
  }

  return dot / Math.sqrt(normA * normB);
}

function averageFrames(frames, fromSec, toSec, frameSec, centerOffsetSec) {
  const result = new Array(12).fill(0);
  let count = 0;

  for (let i = 0; i < frames.length; i += 1) {
    const centerSec = i * frameSec + centerOffsetSec;

    if (centerSec >= fromSec && centerSec < toSec) {
      for (let p = 0; p < 12; p += 1) {
        result[p] += frames[i][p];
      }

      count += 1;
    }
  }

  if (count === 0) {
    return result;
  }

  for (let p = 0; p < 12; p += 1) {
    result[p] /= count;
  }

  return result;
}

function makeObservations(pcm, sampleRate, beats) {
  const { frames, frameSec, centerOffsetSec } = computeChroma(pcm, sampleRate);

  if (frames.length === 0) {
    return [];
  }

  const duration = pcm.length / sampleRate;

  const validBeats = Array.isArray(beats)
    ? beats
        .map((beat) => Number(beat?.timeSec))
        .filter((time) => Number.isFinite(time) && time >= 0 && time <= duration)
        .sort((a, b) => a - b)
        .filter((time, index, all) => index === 0 || time > all[index - 1])
    : [];

  if (validBeats.length >= 2) {
    const boundaries = [...validBeats];

    if (boundaries[0] > 0) {
      boundaries.unshift(0);
    }

    if (boundaries.at(-1) < duration) {
      boundaries.push(duration);
    }

    const observations = [];

    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const startSec = boundaries[i];
      const endSec = boundaries[i + 1];

      if (endSec <= startSec) {
        continue;
      }

      observations.push({
        chroma: averageFrames(frames, startSec, endSec, frameSec, centerOffsetSec),
        startSec,
        endSec,
      });
    }

    if (observations.length > 0) {
      return observations;
    }
  }

  // Each frame owns the hop-long span around its centre; the first and last spans reach the ends of the audio.
  return frames
    .map((chroma, index) => {
      const center = index * frameSec + centerOffsetSec;
      return {
        chroma,
        startSec: index === 0 ? 0 : Math.min(center - frameSec / 2, duration),
        endSec: index === frames.length - 1 ? duration : Math.min(center + frameSec / 2, duration),
      };
    })
    .filter((item) => item.endSec > item.startSec);
}

function buildEmissions(observations) {
  return observations.map(({ chroma }) => {
    const energy = chroma.reduce((sum, value) => sum + value, 0);

    if (energy <= EPSILON) {
      return CHORD_TEMPLATES.map((template) =>
        template.name === "N" ? 0 : -2
      );
    }

    const similarities = CHORD_TEMPLATES
      .slice(0, 24)
      .map((template) => cosineSimilarity(chroma, template.vector));

    const maxSimilarity = Math.max(...similarities);

    return [
      ...similarities.map((similarity) => similarity * 2.5),
      (1 - maxSimilarity) * 2.5 - 0.15,
    ];
  });
}

function viterbi(emissions) {
  if (emissions.length === 0) {
    return [];
  }

  const stateCount = CHORD_TEMPLATES.length;
  const stayBonus = 0.35;

  let previous = emissions[0].slice();
  const backPointers = [];

  for (let frame = 1; frame < emissions.length; frame += 1) {
    const current = new Array(stateCount).fill(-Infinity);
    const back = new Array(stateCount).fill(0);

    for (let state = 0; state < stateCount; state += 1) {
      let bestScore = -Infinity;
      let bestPrevious = 0;

      for (let prior = 0; prior < stateCount; prior += 1) {
        const transition = prior === state ? stayBonus : 0;
        const score = previous[prior] + transition;

        if (score > bestScore) {
          bestScore = score;
          bestPrevious = prior;
        }
      }

      current[state] = bestScore + emissions[frame][state];
      back[state] = bestPrevious;
    }

    previous = current;
    backPointers.push(back);
  }

  let state = previous.indexOf(Math.max(...previous));
  const path = new Array(emissions.length);

  path[path.length - 1] = state;

  for (let frame = backPointers.length - 1; frame >= 0; frame -= 1) {
    state = backPointers[frame][state];
    path[frame] = state;
  }

  return path;
}

function mergeShortSegments(segments, minSegmentSec) {
  if (segments.length < 2) {
    return segments;
  }

  let changed = true;

  while (changed && segments.length > 1) {
    changed = false;

    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];

      if (segment.endSec - segment.startSec >= minSegmentSec) {
        continue;
      }

      let targetIndex;

      if (i === 0) {
        targetIndex = 1;
      } else if (i === segments.length - 1) {
        targetIndex = i - 1;
      } else {
        const leftDuration =
          segments[i - 1].endSec - segments[i - 1].startSec;

        const rightDuration =
          segments[i + 1].endSec - segments[i + 1].startSec;

        targetIndex = leftDuration >= rightDuration ? i - 1 : i + 1;
      }

      const target = segments[targetIndex];

      if (targetIndex < i) {
        target.endSec = segment.endSec;
        target.confidence = Math.min(
          target.confidence,
          segment.confidence,
        );

        segments.splice(i, 1);
      } else {
        target.startSec = segment.startSec;
        target.confidence = Math.min(
          target.confidence,
          segment.confidence,
        );

        segments.splice(i, 1);
      }

      coalesceSameNames(segments);
      changed = true;
      break;
    }
  }

  return segments;
}

// After a short segment is absorbed, "C | C" neighbours can appear (e.g. C, short G, C); join them.
function coalesceSameNames(segments) {
  for (let i = segments.length - 1; i > 0; i -= 1) {
    if (segments[i].name !== segments[i - 1].name) continue;
    const left = segments[i - 1];
    const right = segments[i];
    const leftSec = left.endSec - left.startSec;
    const rightSec = right.endSec - right.startSec;
    left.confidence = (left.confidence * leftSec + right.confidence * rightSec) / Math.max(EPSILON, leftSec + rightSec);
    left.endSec = right.endSec;
    segments.splice(i, 1);
  }
}

export function estimateChords(
  pcm,
  sampleRate,
  { beats, minSegmentSec = 0.5 } = {},
) {
  if (
    !isValidAudio(pcm, sampleRate) ||
    !Number.isFinite(minSegmentSec) ||
    minSegmentSec < 0
  ) {
    return [];
  }

  const observations = makeObservations(pcm, sampleRate, beats);

  if (observations.length === 0) {
    return [];
  }

  const emissions = buildEmissions(observations);
  const path = viterbi(emissions);
  const segments = [];

  for (let i = 0; i < path.length; i += 1) {
    const state = path[i];
    const name = CHORD_TEMPLATES[state].name;
    const observation = observations[i];

    const confidence = name === "N"
      ? Math.max(
          0,
          Math.min(
            1,
            1 - Math.exp(-Math.max(0, emissions[i][24])),
          ),
        )
      : Math.max(0, Math.min(1, emissions[i][state] / 2.5)); // = cosine similarity to the template

    const previous = segments.at(-1);

    if (previous && previous.name === name) {
      previous.endSec = observation.endSec;
      previous.count += 1;
      previous.confidence += (confidence - previous.confidence) / previous.count; // running mean
    } else {
      segments.push({
        name,
        startSec: observation.startSec,
        endSec: observation.endSec,
        confidence,
        count: 1,
      });
    }
  }

  return mergeShortSegments(segments, minSegmentSec).map((segment) => ({
    name: segment.name,
    startSec: Math.max(0, segment.startSec),
    endSec: Math.min(pcm.length / sampleRate, segment.endSec),
    confidence: Math.max(0, Math.min(1, segment.confidence)),
  }));
}
