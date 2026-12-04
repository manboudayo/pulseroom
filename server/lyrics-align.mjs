// [役割] 音声の文字起こしから歌詞の各行のタイミング候補を作る（歌詞の文字は変えない）
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const SPEECH_MAX_BYTES = 95 * 1024 * 1024; // stay safely under 100MiB scribe_v2 limit

/**
 * Normalize text for forced alignment comparison only.
 * The original user lyric line text is NEVER modified.
 */
export function normalizeForAlignment(text) {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFKC")
    .toLowerCase()
    // Katakana -> Hiragana (U+30A1..U+30F6 -> U+3041..U+3096)
    .replace(/[\u30A1-\u30F6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    // Strip punctuation, brackets, whitespace, symbols
    .replace(/[\s\p{P}\p{S}ー〜～・]+/gu, "");
}

function charBigrams(str) {
  if (str.length < 2) return str ? [str] : [];
  const out = [];
  for (let i = 0; i < str.length - 1; i += 1) out.push(str.slice(i, i + 2));
  return out;
}

/**
 * Compute Dice coefficient + character overlap similarity between two normalized strings.
 */
export function textSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ba = charBigrams(a);
  const bb = charBigrams(b);
  const counts = new Map();
  for (const g of bb) counts.set(g, (counts.get(g) ?? 0) + 1);
  let hits = 0;
  for (const g of ba) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      hits += 1;
      counts.set(g, c - 1);
    }
  }
  const dice = (2 * hits) / (ba.length + bb.length);

  // Also check single-char bag overlap for short Japanese lines (kanji vs kana mix)
  const charsB = new Map();
  for (const ch of b) charsB.set(ch, (charsB.get(ch) ?? 0) + 1);
  let chHits = 0;
  for (const ch of a) {
    const c = charsB.get(ch) ?? 0;
    if (c > 0) {
      chHits += 1;
      charsB.set(ch, c - 1);
    }
  }
  const uni = (2 * chHits) / (a.length + b.length);
  return Number((dice * 0.72 + uni * 0.28).toFixed(4));
}

/**
 * Convert transcription verbose_json (words[] or segments[]) into a character-level timeline.
 * Each entry is { ch, startSec, endSec } in monotonically non-decreasing time order.
 */
export function buildCharTimeline(transcription) {
  const units = [];
  const rawWords = Array.isArray(transcription?.words) ? transcription.words : [];
  const rawSegments = Array.isArray(transcription?.segments) ? transcription.segments : [];

  const sourceList = rawWords.length > 0
    ? rawWords.map((w) => ({
        text: String(w.word ?? w.text ?? ""),
        start: Number(w.start),
        end: Number(w.end),
      }))
    : rawSegments.map((s) => ({
        text: String(s.text ?? ""),
        start: Number(s.start),
        end: Number(s.end),
      }));

  for (const item of sourceList) {
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end)) continue;
    const start = Math.max(0, item.start);
    const end = Math.max(start + 0.02, item.end);
    const norm = normalizeForAlignment(item.text);
    if (!norm) continue;
    const step = (end - start) / norm.length;
    for (let i = 0; i < norm.length; i += 1) {
      units.push({
        ch: norm[i],
        startSec: Number((start + step * i).toFixed(4)),
        endSec: Number((start + step * (i + 1)).toFixed(4)),
      });
    }
  }
  return units;
}

/**
 * Align user-supplied canonical lyric lines to a speech transcription without changing lyric text.
 * Uses monotonic sliding-window matching with expected progress prior and interpolation fallback.
 */
export function alignLyricsToTranscript(lyricLines, transcription, options = {}) {
  const timeline = buildCharTimeline(transcription);
  const fullText = timeline.map((u) => u.ch).join("");
  const totalChars = timeline.length;
  const durationSec = Number.isFinite(options.durationSec) && options.durationSec > 0
    ? options.durationSec
    : (timeline.length > 0 ? timeline[timeline.length - 1].endSec : 0);

  if (!Array.isArray(lyricLines) || lyricLines.length === 0) {
    return { lines: [], matchedCount: 0, interpolatedCount: 0, transcriptChars: totalChars };
  }

  const normalizedLines = lyricLines.map((line) => ({
    line,
    norm: normalizeForAlignment(line.text ?? ""),
  }));
  const totalLyricChars = Math.max(1, normalizedLines.reduce((sum, item) => sum + Math.max(1, item.norm.length), 0));

  if (totalChars === 0) {
    return {
      lines: lyricLines.map((line) => ({
        id: line.id,
        text: line.text,
        startSec: line.startSec ?? null,
        endSec: line.endSec ?? null,
        confidence: 0,
        alignmentSource: "unmatched",
      })),
      matchedCount: 0,
      interpolatedCount: 0,
      transcriptChars: 0,
    };
  }

  let cursor = 0;
  let consumedLyricChars = 0;
  const rawMatches = [];

  for (let idx = 0; idx < normalizedLines.length; idx += 1) {
    const { line, norm } = normalizedLines[idx];
    const lineWeight = Math.max(1, norm.length);
    const expectedStartFrac = consumedLyricChars / totalLyricChars;
    const expectedPos = Math.round(expectedStartFrac * totalChars);
    consumedLyricChars += lineWeight;

    if (!norm) {
      rawMatches.push({ line, startIdx: null, endIdx: null, confidence: 0, matched: false });
      continue;
    }

    const searchSlack = Math.max(24, Math.round(totalChars * 0.28));
    const windowStart = Math.max(cursor, Math.min(totalChars - 1, expectedPos - searchSlack));
    const windowEnd = Math.min(totalChars, Math.max(cursor + norm.length + 12, expectedPos + searchSlack + norm.length));
    const minLen = Math.max(1, Math.round(norm.length * 0.55));
    const maxLen = Math.max(minLen + 1, Math.round(norm.length * 1.65));

    let bestScore = -1;
    let bestSim = 0;
    let bestStart = -1;
    let bestEnd = -1;

    const posStep = windowEnd - windowStart > 160 ? 2 : 1;
    for (let s = windowStart; s < windowEnd; s += posStep) {
      const lenCandidates = [
        Math.round(norm.length * 0.75),
        norm.length,
        Math.round(norm.length * 1.25),
      ];
      for (const rawLen of lenCandidates) {
        const len = Math.max(minLen, Math.min(maxLen, rawLen));
        const e = Math.min(totalChars, s + len);
        if (e <= s) continue;
        const slice = fullText.slice(s, e);
        const sim = textSimilarity(norm, slice);
        const distPenalty = Math.abs(s - expectedPos) / Math.max(1, totalChars) * 0.16;
        const score = sim - distPenalty;
        if (score > bestScore) {
          bestScore = score;
          bestSim = sim;
          bestStart = s;
          bestEnd = e;
        }
      }
    }

    // Refine +/-2 chars around the best span when found
    if (bestStart >= 0 && bestSim >= 0.28) {
      for (let ds = -2; ds <= 2; ds += 1) {
        for (let de = -2; de <= 2; de += 1) {
          const s = Math.max(cursor, bestStart + ds);
          const e = Math.min(totalChars, bestEnd + de);
          if (e <= s) continue;
          const sim = textSimilarity(norm, fullText.slice(s, e));
          if (sim > bestSim) {
            bestSim = sim;
            bestStart = s;
            bestEnd = e;
          }
        }
      }
    }

    if (bestStart >= 0 && bestSim >= 0.3) {
      rawMatches.push({ line, startIdx: bestStart, endIdx: bestEnd, confidence: Number(bestSim.toFixed(3)), matched: true });
      cursor = Math.max(cursor, Math.min(totalChars, bestEnd));
    } else {
      rawMatches.push({ line, startIdx: null, endIdx: null, confidence: Number(Math.max(0, bestSim).toFixed(3)), matched: false });
    }
  }

  // Convert matched indices to seconds and interpolate unmatched lines monotonically between neighbors.
  const results = rawMatches.map((m) => ({
    id: m.line.id,
    text: m.line.text, // Canonical user text preserved verbatim
    startSec: m.matched && m.startIdx !== null ? Number(timeline[m.startIdx].startSec.toFixed(3)) : null,
    endSec: m.matched && m.endIdx !== null ? Number(timeline[Math.max(m.startIdx, m.endIdx - 1)].endSec.toFixed(3)) : null,
    confidence: m.confidence,
    alignmentSource: m.matched ? "aligned" : "interpolated",
  }));

  let interpolatedCount = 0;
  for (let i = 0; i < results.length; i += 1) {
    if (results[i].startSec !== null) continue;
    // Find nearest matched predecessor and successor
    let prevIdx = -1;
    for (let p = i - 1; p >= 0; p -= 1) {
      if (results[p].endSec !== null) { prevIdx = p; break; }
    }
    let nextIdx = -1;
    for (let n = i + 1; n < results.length; n += 1) {
      if (results[n].startSec !== null) { nextIdx = n; break; }
    }
    const spanStart = prevIdx >= 0 ? results[prevIdx].endSec : timeline[0].startSec;
    const spanEnd = nextIdx >= 0 ? results[nextIdx].startSec : Math.max(durationSec, timeline[totalChars - 1].endSec);
    const gapCount = (nextIdx >= 0 ? nextIdx : results.length) - (prevIdx + 1);
    const offset = i - (prevIdx + 1);
    const safeSpan = Math.max(0.2 * gapCount, spanEnd - spanStart);
    const segLen = safeSpan / Math.max(1, gapCount);
    const s = spanStart + segLen * offset;
    const e = s + Math.max(0.15, segLen * 0.92);
    results[i].startSec = Number(Math.max(0, s).toFixed(3));
    results[i].endSec = Number(Math.max(results[i].startSec + 0.1, e).toFixed(3));
    results[i].confidence = Number(Math.min(0.25, results[i].confidence).toFixed(3));
    results[i].alignmentSource = "interpolated";
    interpolatedCount += 1;
  }

  // Enforce strict monotonic ordering across all lines
  for (let i = 1; i < results.length; i += 1) {
    const prev = results[i - 1];
    const curr = results[i];
    if (prev.endSec !== null && curr.startSec !== null && curr.startSec < prev.startSec) {
      curr.startSec = Number(prev.endSec.toFixed(3));
    }
    if (curr.startSec !== null && curr.endSec !== null && curr.endSec <= curr.startSec) {
      curr.endSec = Number((curr.startSec + 0.25).toFixed(3));
    }
  }

  const matchedCount = results.filter((r) => r.alignmentSource === "aligned").length;
  return {
    lines: results,
    matchedCount,
    interpolatedCount,
    transcriptChars: totalChars,
  };
}

/**
 * Call WebDev Speech-to-Text API (/v1/audio/transcriptions) using scribe_v2 for word timestamps.
 */
export async function transcribeAudioFile({
  filePath,
  fileName,
  mimeType = "audio/mpeg",
  language,
  apiUrl,
  apiKey,
  model = "scribe_v2",
  fetchImpl = globalThis.fetch,
}) {
  if (!apiUrl || !apiKey) throw new Error("speech_api_not_configured");
  const bytes = await readFile(filePath);
  if (bytes.length === 0) throw new Error("audio_empty");
  if (bytes.length > SPEECH_MAX_BYTES) throw new Error("audio_too_large_for_transcription");

  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType || "audio/mpeg" }), basename(fileName || filePath));
  form.append("model", model);
  form.append("response_format", "verbose_json");
  if (language) form.append("language", language);

  const endpoint = `${String(apiUrl).replace(/\/+$/, "")}/v1/audio/transcriptions`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`speech_api_failed:${response.status}:${detail.slice(0, 200)}`);
  }
  return response.json();
}
