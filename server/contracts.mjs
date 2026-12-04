// [役割] つなぎ目の約束（データの形）を確かめる関数。サーバーが保存する song.rhythm・拍子表・テンポ表・自動ステムの形をここで1か所に決める
//
// Each check returns a list of problems in Japanese ("" = fine). The worker runs checkRhythm on
// every analysis and turns problems into warnings, so a broken joint shows up in the app
// instead of silently feeding the screen bad data. Tests run the same checks.

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
/** Every meter a timetable row may have — automatic (meter-analysis barMeter) or typed in (TimelineEditor). Same list as src/lib/meters.ts. */
export const ALLOWED_METERS = Object.freeze(["1/4", "2/4", "3/4", "4/4", "5/4", "6/4", "7/4", "3/8", "5/8", "6/8", "7/8", "9/8", "10/8", "12/8"]);
const METER_SET = new Set(ALLOWED_METERS);
/** Gaps or overlaps between rows larger than this are reported (1 µs: rows are rounded to 6 decimals). */
const JOIN_TOLERANCE_SEC = 2e-6;

/**
 * Meter timetable (`song.rhythm.meterMap`): rows cover the song in order without gaps.
 * { status: "candidate", pulseUnit: 8, subdivision: 2, firstDownbeatSec: number|null,
 *   segments: [{ startSec, endSec, numerator, denominator, bars, startBar }],
 *   bars: [{ startSec, endSec, pulses, numerator, denominator }] }
 */
export function checkMeterMap(meterMap, durationSec) {
  if (meterMap === null || meterMap === undefined) return [];
  const problems = [];
  if (meterMap.status !== "candidate") problems.push("meterMap.status は \"candidate\"");
  if (meterMap.pulseUnit !== 8) problems.push("meterMap.pulseUnit は 8");
  if (!(meterMap.firstDownbeatSec === null || isNum(meterMap.firstDownbeatSec))) problems.push("meterMap.firstDownbeatSec は数値か null");
  const segments = Array.isArray(meterMap.segments) ? meterMap.segments : null;
  if (!segments) return [...problems, "meterMap.segments が配列ではない"];
  let barCount = 0;
  segments.forEach((s, i) => {
    const where = `meterMap.segments[${i}]`;
    if (!isNum(s.startSec) || !isNum(s.endSec) || !(s.endSec > s.startSec)) problems.push(`${where}: startSec < endSec の数値`);
    if (!METER_SET.has(`${s.numerator}/${s.denominator}`)) problems.push(`${where}: 拍子 ${s.numerator}/${s.denominator} は許可リスト外`);
    if (!Number.isInteger(s.bars) || s.bars < 1) problems.push(`${where}: bars は1以上の整数`);
    if (s.startBar !== barCount + 1) problems.push(`${where}: startBar は ${barCount + 1}`);
    barCount += Number.isInteger(s.bars) ? s.bars : 0;
    if (i > 0 && Math.abs(s.startSec - segments[i - 1].endSec) > JOIN_TOLERANCE_SEC) problems.push(`${where}: 前の行の endSec とつながっていない`);
    if (isNum(durationSec) && s.endSec > durationSec + JOIN_TOLERANCE_SEC) problems.push(`${where}: 曲の長さを超えている`);
  });
  if (Array.isArray(meterMap.bars) && meterMap.bars.length !== barCount) problems.push(`meterMap.bars の数（${meterMap.bars.length}）が segments の合計（${barCount}）と違う`);
  return problems;
}

/**
 * Tempo timetable (`song.rhythm.tempoTimeline`): rows cover the song in order without gaps.
 * [{ startSec, endSec, bpm, bpmEnd }]  — bpmEnd: null = steady, number = linear ramp to it.
 */
export function checkTempoTimeline(rows, durationSec) {
  if (rows === null || rows === undefined) return [];
  if (!Array.isArray(rows)) return ["tempoTimeline が配列ではない"];
  const problems = [];
  rows.forEach((r, i) => {
    const where = `tempoTimeline[${i}]`;
    if (!isNum(r.startSec) || !isNum(r.endSec) || !(r.endSec > r.startSec)) problems.push(`${where}: startSec < endSec の数値`);
    if (!isNum(r.bpm) || r.bpm < 20 || r.bpm > 400) problems.push(`${where}: bpm は 20〜400`);
    if (!(r.bpmEnd === null || r.bpmEnd === undefined || (isNum(r.bpmEnd) && r.bpmEnd >= 20 && r.bpmEnd <= 400))) problems.push(`${where}: bpmEnd は null か 20〜400`);
    if (i > 0 && Math.abs(r.startSec - rows[i - 1].endSec) > JOIN_TOLERANCE_SEC) problems.push(`${where}: 前の行の endSec とつながっていない`);
    if (isNum(durationSec) && r.endSec > durationSec + JOIN_TOLERANCE_SEC) problems.push(`${where}: 曲の長さを超えている`);
  });
  return problems;
}

/**
 * `song.rhythm` as the worker saves it. Only the joints the screen reads are checked:
 * tempo.bpm, phaseOffsetSec, beatGrid.beats (time order), tenSecondWindows, timing, meterMap, tempoTimeline.
 */
export function checkRhythm(rhythm, durationSec) {
  if (!rhythm || typeof rhythm !== "object") return ["rhythm がない"];
  const problems = [];
  if (!isNum(rhythm.tempo?.bpm) || rhythm.tempo.bpm < 20 || rhythm.tempo.bpm > 400) problems.push("rhythm.tempo.bpm は 20〜400");
  if (!isNum(rhythm.phaseOffsetSec)) problems.push("rhythm.phaseOffsetSec は数値");
  const beats = rhythm.beatGrid?.beats;
  if (!Array.isArray(beats)) problems.push("rhythm.beatGrid.beats が配列ではない");
  else if (beats.some((b, i) => !isNum(b.timeSec) || (i > 0 && b.timeSec <= beats[i - 1].timeSec))) problems.push("rhythm.beatGrid.beats は時刻が増えていく数値");
  if (!Array.isArray(rhythm.tenSecondWindows)) problems.push("rhythm.tenSecondWindows が配列ではない");
  if (rhythm.timing) {
    if (typeof rhythm.timing.anchor !== "string") problems.push("rhythm.timing.anchor は音源名");
    if (!Array.isArray(rhythm.timing.sources)) problems.push("rhythm.timing.sources が配列ではない");
  }
  problems.push(...checkMeterMap(rhythm.meterMap, durationSec), ...checkTempoTimeline(rhythm.tempoTimeline, durationSec));
  return problems;
}

/** One `song.autoStems` record on the server (see auto-stems.mjs AutoStemRecord). */
export function checkAutoStem(record) {
  const problems = [];
  if (record?.kind !== "auto_stem") problems.push("autoStem.kind は \"auto_stem\"");
  for (const key of ["id", "name", "part", "storageKey", "model", "sourceAssetId", "createdAt"]) if (typeof record?.[key] !== "string" || !record[key]) problems.push(`autoStem.${key} は文字列`);
  if (record?.mimeType !== "audio/mp4") problems.push("autoStem.mimeType は audio/mp4");
  if (!isNum(record?.bytes) || record.bytes <= 0) problems.push("autoStem.bytes は正の数");
  return problems;
}

/** What the browser receives for a song: never a storage key. */
export function checkPublicSong(song) {
  const leaks = [...(song?.assets ?? []), ...(song?.stems ?? []), ...(song?.autoStems ?? [])].filter((item) => "storageKey" in item);
  return leaks.length ? [`storageKey が画面に渡っている（${leaks.length}件）`] : [];
}
