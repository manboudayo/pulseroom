import type { AssetKind, SongProject } from "../domain/music";

export const selectableStemParts = [
  ["vocal", "ボーカル"],
  ["drums", "ドラム"],
  ["bass", "ベース"],
  ["guitar", "ギター"],
  ["piano", "ピアノ"],
  ["synth", "シンセ"],
  ["strings", "ストリングス"],
  ["other", "その他"],
] as const;

export type SelectableStemPart = typeof selectableStemParts[number][0];

export function statusLabel(status: SongProject["rhythm"]["status"]): string {
  return status === "ready" ? "解析済み" : status === "analyzing" ? "解析中" : status === "queued" ? "待機中" : status === "failed" ? "失敗" : "要確認";
}

export function assetKindLabel(kind: AssetKind): string {
  const labels: Record<AssetKind, string> = { audio: "音源", image: "画像", lyrics: "歌詞", analysis: "解析JSON", other: "資料" };
  return labels[kind];
}

export function stemPartLabel(part: string): string {
  const labels: Record<string, string> = { vocal: "ボーカル", drums: "ドラム", bass: "ベース", guitar: "ギター", piano: "ピアノ", synth: "シンセ", strings: "ストリングス", other: "その他" };
  return labels[part] ?? part;
}
