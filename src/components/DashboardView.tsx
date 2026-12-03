import type { Dispatch, SetStateAction } from "react";
import type { SongProject, TrackAsset } from "../domain/music";
import { assetKindLabel, selectableStemParts, statusLabel, type SelectableStemPart } from "../lib/labels";
import { formatBpm, formatBytes } from "../lib/rhythm";

type Props = {
  project: SongProject;
  updateProject: (patch: Partial<SongProject>) => void;
  selectedAsset: TrackAsset | undefined;
  importAudio: (file: File) => void;
  importStem: (part: SelectableStemPart, file: File) => void;
  importAttachment: (file: File) => Promise<void>;
  selectedStemParts: SelectableStemPart[];
  setSelectedStemParts: Dispatch<SetStateAction<SelectableStemPart[]>>;
  instrumentConfirmed: boolean;
  setInstrumentConfirmed: Dispatch<SetStateAction<boolean>>;
  startAnalysis: () => void;
  setView: (view: "dashboard" | "analysis" | "practice" | "lyrics") => void;
};

/** 曲登録・楽器編成・ステム登録・資料の画面。 */
export function DashboardView(props: Props) {
  const { project, updateProject, selectedAsset, importAudio, importStem, importAttachment, selectedStemParts, setSelectedStemParts, instrumentConfirmed, setInstrumentConfirmed, startAnalysis, setView } = props;
  return (
    <div className="workspace-grid"><section className="panel"><div className="panel-heading"><div><p className="kicker">SOURCE</p><h2>曲を登録</h2></div><span className="badge neutral">仮完成版</span></div><label className="field-label">YouTube URL（取得処理は解析ジョブへ接続予定）<input value={project.youtubeUrl} onChange={(event) => updateProject({ youtubeUrl: event.target.value })} placeholder="https://www.youtube.com/watch?v=..." /></label><label className="field-label">音源ファイル（WAV / MP3 / M4A）<input type="file" accept="audio/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) importAudio(file); }} /></label>{selectedAsset && <div className="file-row"><span className="file-icon">♫</span><div><strong>{selectedAsset.name}</strong><small>{formatBytes(selectedAsset.bytes)} · ブラウザ試聴可能</small></div></div>}<label className="field-label">曲の資料（PNG / JPG / 歌詞 / JSON / PDF等）<input type="file" accept="image/*,.txt,.md,.json,.pdf" multiple onChange={(event) => { Array.from(event.target.files ?? []).forEach(importAttachment); event.currentTarget.value = ""; }} /></label><div className="instrument-check-card"><strong>この曲に入っている楽器を確認</strong><p>自動分離や解析の前に、実際の曲に含まれるパートを確認してください。選択したパートだけをステム登録・将来の分離対象にします。</p><div className="instrument-checks">{selectableStemParts.map(([part, label]) => <label key={part}><input type="checkbox" checked={selectedStemParts.includes(part)} onChange={() => { setSelectedStemParts((current) => { const next = current.includes(part) ? current.filter((item) => item !== part) : [...current, part]; updateProject({ confirmedStemParts: next, instrumentConfirmationStatus: "pending" }); return next; }); setInstrumentConfirmed(false); }} /><span>{label}</span></label>)}</div><button className="secondary" disabled={selectedStemParts.length === 0} onClick={() => { setInstrumentConfirmed(true); updateProject({ confirmedStemParts: selectedStemParts, instrumentConfirmationStatus: "confirmed" }); }}>{instrumentConfirmed ? "編成を確認済み" : "この編成で確定"}</button></div>{instrumentConfirmed && <div className="stem-upload-grid"><strong>確認済みパートのステム音源（任意）</strong>{selectableStemParts.filter(([part]) => selectedStemParts.includes(part)).map(([part, label]) => <label key={part}><span>{label}</span><input type="file" accept="audio/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) importStem(part, file); }} />{project.stems.find((stem) => stem.part === part) && <small>登録済み</small>}</label>)}</div>}<div className="asset-list">{project.assets.filter((asset) => asset.id !== project.sourceAssetId).map((asset) => <div className="asset-row" key={asset.id}><span className="asset-kind">{assetKindLabel(asset.kind)}</span><strong>{asset.name}</strong><small>{formatBytes(asset.bytes)}</small></div>)}</div><div className="button-row"><button className="primary" onClick={startAnalysis}>解析を開始</button><button className="secondary" onClick={() => setView("analysis")}>解析状態を見る</button></div><div className="quick-actions"><strong>次に触る</strong><button onClick={() => setView("practice")}>▶ 練習プレイヤーを開く</button><button onClick={() => setView("lyrics")}>歌詞・セクションを編集</button></div><p className="hint">音源・資料は曲単位で管理する前提です。重いステム分離・文字起こしは進捗を持つ解析ジョブへ接続します。</p></section><section className="panel panel-accent"><div className="panel-heading"><div><p className="kicker">RHYTHM QUALITY</p><h2>クリック検証</h2></div><span className={`badge ${project.rhythm.status === "needs_review" ? "review" : "good"}`}>{statusLabel(project.rhythm.status)}</span></div><div className="quality-number"><strong>{project.rhythm.overallMedianDeviationMs?.toFixed(3) ?? "—"}</strong><span>ms · 全体中央値</span></div><div className="metric-grid"><div><span>最大偏差</span><strong>{project.rhythm.overallMaxDeviationMs?.toFixed(3) ?? "—"} ms</strong></div><div><span>検証窓</span><strong>10秒ごと</strong></div><div><span>クリック</span><strong>アクセントなし</strong></div><div><span>時刻分解能</span><strong>{(project.rhythm.timeResolutionSec * 1000).toFixed(4)} ms</strong></div></div><button className="link-button" onClick={() => setView("analysis")}>10秒窓の内訳を確認 →</button></section></div>
  );
}
