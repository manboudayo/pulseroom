// [役割] 歌詞の取り込み・セクションの作成・各種ラベル（日本語表示名）
import type { AssetKind, LyricLine, Section, SelectableStemPart, SongProject } from "../domain/music";
import { createDemoAnalysis } from "./rhythm";

export type SectionTemplate = { name: string; kind: Section["kind"]; description: string };

// 数字だけの「1A」ではなく、役割を先に置くことで曲順を読みやすくする。
export const sectionTemplates: SectionTemplate[] = [
  { name: "イントロ", kind: "intro", description: "曲の導入" },
  { name: "Aメロ 1", kind: "verse", description: "最初の歌メロ" },
  { name: "Aメロ 1'", kind: "verse", description: "Aメロの派生・後半" },
  { name: "Bメロ 1", kind: "prechorus", description: "サビ前の展開" },
  { name: "サビ 1", kind: "chorus", description: "最初のサビ" },
  { name: "間奏", kind: "interlude", description: "歌のないつなぎ" },
  { name: "Aメロ 2", kind: "verse", description: "2回目のAメロ" },
  { name: "Cメロ", kind: "bridge", description: "中間部の別展開" },
  { name: "ラスサビ", kind: "chorus", description: "最後のサビ" },
  { name: "アウトロ", kind: "outro", description: "曲の終わり" },
];

export const sectionColors = ["#59d4c7", "#6ea8ff", "#b78cff", "#ffb95e", "#ff7d8d", "#70e3a0", "#f39bd3", "#8bc7d9", "#f4d35e", "#aab7c4"];

export const selectableStemParts: readonly [SelectableStemPart, string][] = [
  ["vocal", "ボーカル"],
  ["drums", "ドラム"],
  ["bass", "ベース"],
  ["guitar", "ギター"],
  ["piano", "ピアノ"],
  ["synth", "シンセ"],
  ["strings", "ストリングス"],
  ["other", "その他"],
];

export function sectionKindLabel(kind: Section["kind"]): string {
  const labels: Record<Section["kind"], string> = {
    intro: "導入",
    verse: "歌メロ",
    prechorus: "サビ前",
    chorus: "サビ",
    bridge: "展開部",
    interlude: "間奏",
    outro: "終奏",
    unknown: "未分類",
  };
  return labels[kind];
}

export function sectionTemplateFor(index: number): SectionTemplate {
  return sectionTemplates[index] ?? { name: `展開 ${index + 1}`, kind: "unknown", description: "未分類の展開" };
}

export function statusLabel(status: SongProject["rhythm"]["status"]): string {
  return status === "ready"
    ? "解析済み"
    : status === "analyzing"
      ? "解析中"
      : status === "queued"
        ? "待機中"
        : status === "failed"
          ? "失敗"
          : "要確認";
}

export function assetKindLabel(kind: AssetKind): string {
  const labels: Record<AssetKind, string> = { audio: "音源", image: "画像", lyrics: "歌詞", analysis: "解析JSON", other: "資料" };
  return labels[kind];
}

export function stemPartLabel(part: string): string {
  const labels: Record<string, string> = {
    vocal: "ボーカル",
    drums: "ドラム",
    bass: "ベース",
    guitar: "ギター",
    piano: "ピアノ",
    synth: "シンセ",
    strings: "ストリングス",
    other: "その他",
  };
  return labels[part] ?? part;
}

export function parseLyrics(text: string, durationSec: number): { lines: LyricLine[]; sections: Section[] } {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((part) => part.split("\n").map((line) => line.trim()).filter(Boolean))
    .filter((part) => part.length > 0);
  const totalLines = paragraphs.reduce((sum, part) => sum + part.length, 0);
  let lineIndex = 0;
  const lines: LyricLine[] = [];
  const sections: Section[] = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const sectionStart = totalLines ? (lineIndex / totalLines) * durationSec : 0;
    const sectionEnd = totalLines ? ((lineIndex + paragraph.length) / totalLines) * durationSec : durationSec;
    const lyricLineIds: string[] = [];
    paragraph.forEach((lineText) => {
      const id = `lyric-${lineIndex + 1}`;
      lyricLineIds.push(id);
      lines.push({ id, text: lineText, startSec: null, endSec: null, startSample: null, endSample: null, confidence: null });
      lineIndex += 1;
    });
    const template = sectionTemplateFor(paragraphIndex);
    sections.push({
      id: `section-${paragraphIndex + 1}`,
      name: template.name,
      startSec: sectionStart,
      endSec: sectionEnd,
      kind: template.kind,
      lyricLineIds,
    });
  });
  return { lines, sections };
}

export function makeInitialProject(): SongProject {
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
    manualRhythmOverrides: null,
    audioMeta: null,
    futureCodes: [],
    analysisJobId: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Classifies an attachment by MIME type / extension (images, analysis JSON, lyric text, other). */
export function assetKindForFile(file: { name: string; type: string }): AssetKind {
  if (file.type.startsWith("image/")) return "image";
  if (file.name.endsWith(".json")) return "analysis";
  if (file.name.endsWith(".txt") || file.name.endsWith(".md")) return "lyrics";
  return "other";
}
