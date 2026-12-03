import type { SongProject } from "../domain/music";
import { parseLyrics } from "../domain/sections";
import { createDemoAnalysis } from "./rhythm";

export const STORAGE_KEY = "pulseroom:demo-song:v2";

export function makeProject(): SongProject {
  const rhythm = createDemoAnalysis();
  const lyricsText = "（デモ）イントロ\n\n（デモ）Aメロの歌詞 1\n（デモ）Aメロの歌詞 2\n\n（デモ）Aメロ 1' の歌詞\n\n（デモ）Bメロの歌詞\n\n（デモ）サビの歌詞 1\n（デモ）サビの歌詞 2\n\n（デモ）間奏\n\n（デモ）Aメロ 2 の歌詞\n\n（デモ）Cメロの歌詞\n\n（デモ）ラスサビの歌詞\n\n（デモ）アウトロ";
  const parsedLyrics = parseLyrics(lyricsText, rhythm.durationSec);
  const demoLines = parsedLyrics.lines.map((line) => {
    const section = parsedLyrics.sections.find((candidate) => candidate.lyricLineIds.includes(line.id));
    return { ...line, startSec: section?.startSec ?? 0, endSec: section?.endSec ?? rhythm.durationSec };
  });
  return {
    id: "demo-song",
    title: "デモ曲 — 高精度リズム解析",
    artist: "PulseRoom",
    youtubeUrl: "",
    durationSec: rhythm.durationSec,
    sourceAssetId: null,
    assets: [],
    stems: [],
    lyricsText,
    lyricLines: demoLines,
    sections: parsedLyrics.sections,
    rhythm,
    futureCodes: [],
    analysisJobId: null,
    updatedAt: new Date().toISOString(),
  };
}

export function loadStoredProject(): SongProject {
  const fresh = makeProject();
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return fresh;
    const parsed = JSON.parse(stored) as Partial<SongProject>;
    return { ...fresh, ...parsed, assets: parsed.assets ?? fresh.assets, stems: parsed.stems ?? fresh.stems };
  } catch {
    return fresh;
  }
}

export function persistProject(project: SongProject): void {
  const persistable = { ...project, assets: project.assets.map(({ localUrl: _localUrl, ...asset }) => asset) };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable));
}
