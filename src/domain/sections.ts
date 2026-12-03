import type { LyricLine, Section } from "./music";

export type SectionTemplate = { name: string; kind: Section["kind"]; description: string };

// 数字だけの「1A」ではなく、役割を先に置くことで曲順を読みやすくする。
// 10個を超える場合は、最後の汎用パターンへフォールバックする。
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

export function sectionKindLabel(kind: Section["kind"]): string {
  const labels: Record<Section["kind"], string> = { intro: "導入", verse: "歌メロ", prechorus: "サビ前", chorus: "サビ", bridge: "展開部", interlude: "間奏", outro: "終奏", unknown: "未分類" };
  return labels[kind];
}

export function sectionTemplateFor(index: number): SectionTemplate {
  return sectionTemplates[index] ?? { name: `展開 ${index + 1}`, kind: "unknown", description: "未分類の展開" };
}

export function parseLyrics(text: string, durationSec: number): { lines: LyricLine[]; sections: Section[] } {
  const paragraphs = text.split(/\n\s*\n/).map((part) => part.split("\n").map((line) => line.trim()).filter(Boolean)).filter((part) => part.length > 0);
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
    sections.push({ id: `section-${paragraphIndex + 1}`, name: template.name, startSec: sectionStart, endSec: sectionEnd, kind: template.kind, lyricLineIds });
  });
  return { lines, sections };
}
