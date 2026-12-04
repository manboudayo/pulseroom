// [役割] 区間ごとのテンポから拍を並べる（beat-timing.mjs の当てはめが失敗したときの予備）
/**
 * Build a beat grid from a piecewise-constant tempo map.
 *
 * Beat phase is accumulated continuously in beat units. When a tempo boundary
 * falls between two beats, the remaining fraction of the beat is carried into
 * the next segment rather than restarting the beat at the boundary.
 *
 * @param {object} options
 * @param {Array<{startSec:number,endSec:number,bpm:number,confidence:number}>} options.segments
 * @param {number} [options.firstBeatSec=0]
 * @param {number} options.durationSec
 * @param {number} [options.sampleRate=48000]
 * @param {number} [options.beatsPerBar=4]
 * @param {number} [options.maxBeats=100000]
 * @returns {Array<{timeSec:number,sampleIndex:number,beatInBar:number,bar:number,bpm:number,confidence:number}>}
 */
const BOUNDARY_TOLERANCE_SEC = 1e-6;

export function buildVariableBeatGrid(options) {
  // null / non-object input returns [] instead of throwing.
  const {
    segments,
    firstBeatSec = 0,
    durationSec,
    sampleRate = 48000,
    beatsPerBar = 4,
    maxBeats = 100000,
  } = options && typeof options === 'object' ? options : {};
  if (!Array.isArray(segments) || segments.length === 0) return [];
  if (!Number.isFinite(firstBeatSec)) return [];
  if (!Number.isFinite(durationSec) || durationSec < 0) return [];
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return [];
  if (!Number.isInteger(beatsPerBar) || beatsPerBar <= 0) return [];
  if (!Number.isInteger(maxBeats) || maxBeats <= 0) return [];
  // Validate and copy only the fields used below. The input is never mutated.
  const tempoMap = [];
  let previousStart = -Infinity;
  let previousEnd = -Infinity;
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object') return [];
    const { startSec, endSec, bpm, confidence } = segment;
    if (
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec) ||
      endSec <= startSec ||
      !Number.isFinite(bpm) ||
      bpm <= 0
    ) {
      return [];
    }
    // Overlap beyond rounding noise is a malformed map.
    if (startSec < previousStart || startSec < previousEnd - BOUNDARY_TOLERANCE_SEC) return [];
    tempoMap.push({ startSec, endSec, bpm, confidence: Number.isFinite(confidence) ? confidence : null });
    previousStart = startSec;
    previousEnd = endSec;
  }
  // Real tempo maps (server/tempo-map.mjs) are built from onset windows and can
  // leave small gaps or rounding overlaps. Each segment's tempo is held until the
  // next segment starts, so a gap keeps the previous tempo instead of dropping
  // the whole grid.
  for (let i = 0; i < tempoMap.length - 1; i += 1) {
    tempoMap[i].endSec = tempoMap[i + 1].startSec;
  }
  if (firstBeatSec >= durationSec) return [];
  const result = [];
  let timeSec = firstBeatSec;
  let segmentIndex = 0;
  let beatNumber = 0;
  // The first tempo is extended before the first segment.
  // The final tempo is extended after the last segment.
  while (
    segmentIndex < tempoMap.length - 1 &&
    timeSec >= tempoMap[segmentIndex].endSec
  ) {
    segmentIndex += 1;
  }
  while (result.length < maxBeats && timeSec < durationSec) {
    // At an exact boundary, the beat belongs to the segment on the right.
    while (
      segmentIndex < tempoMap.length - 1 &&
      timeSec >= tempoMap[segmentIndex].endSec
    ) {
      segmentIndex += 1;
    }
    const activeSegment = tempoMap[segmentIndex];
    result.push({
      timeSec,
      sampleIndex: Math.round(timeSec * sampleRate),
      beatInBar: beatNumber % beatsPerBar,
      bar: Math.floor(beatNumber / beatsPerBar),
      bpm: activeSegment.bpm,
      confidence: activeSegment.confidence,
    });
    beatNumber += 1;
    // Advance exactly one beat of phase. If a segment boundary is encountered,
    // consume the phase accumulated before it and continue with the new tempo.
    let remainingBeat = 1;
    let cursorSec = timeSec;
    while (remainingBeat > 0) {
      // Skip boundaries at or behind the cursor.
      while (
        segmentIndex < tempoMap.length - 1 &&
        cursorSec >= tempoMap[segmentIndex].endSec
      ) {
        segmentIndex += 1;
      }
      const current = tempoMap[segmentIndex];
      const secondsPerBeat = 60 / current.bpm;
      const nextBoundarySec =
        segmentIndex < tempoMap.length - 1
          ? current.endSec
          : Infinity;
      const secondsUntilBoundary = nextBoundarySec - cursorSec;
      const phaseUntilBoundary =
        secondsUntilBoundary / secondsPerBeat;
      if (remainingBeat <= phaseUntilBoundary) {
        cursorSec += remainingBeat * secondsPerBeat;
        remainingBeat = 0;
      } else {
        remainingBeat -= phaseUntilBoundary;
        cursorSec = nextBoundarySec;
        segmentIndex += 1;
      }
    }
    timeSec = cursorSec;
  }
  return result;
}
