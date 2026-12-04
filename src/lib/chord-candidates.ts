// [役割] 推定されたコード候補を、自分のコード一覧に採用する
import type { ChordCandidate, FutureCodeEvent } from "../domain/music";

const sameEvent = (code: FutureCodeEvent, chord: ChordCandidate) =>
  code.source === "audio_model" && code.name === chord.name && code.startSec === chord.startSec;

/** True when this estimated chord has already been copied into the user's chord list. */
export function isAdopted(codes: FutureCodeEvent[], chord: ChordCandidate): boolean {
  return codes.some((code) => sameEvent(code, chord));
}

/** Copy estimated chords into the user's list as source "audio_model", skipping ones already adopted. */
export function adoptChordCandidates(codes: FutureCodeEvent[], chords: ChordCandidate[], idPrefix = `code-auto-${Date.now()}`): FutureCodeEvent[] {
  const added = chords
    .filter((chord) => !isAdopted(codes, chord))
    .map((chord, index) => ({
      id: `${idPrefix}-${index}`,
      name: chord.name,
      startSec: chord.startSec,
      endSec: chord.endSec,
      confidence: chord.confidence,
      source: "audio_model" as const,
    }));
  return added.length ? [...codes, ...added] : codes;
}
