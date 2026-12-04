// [役割] 画面: 曲ワークスペース（音源・資料のアップロード、YouTube取込、プレビュー）
import { useState } from "react";
import type { AppView } from "../domain/app-state";
import type { RhythmAnalysis, SelectableStemPart, SongProject, TrackAsset } from "../domain/music";
import { assetKindLabel, selectableStemParts, statusLabel } from "../lib/lyrics";
import { formatBpm, formatBytes } from "../lib/rhythm";

interface DashboardViewProps {
  project: SongProject;
  effectiveRhythm: RhythmAnalysis;
  selectedAsset?: TrackAsset;
  apiSongReady: boolean;
  youtubeBusy: boolean;
  youtubeError: string;
  apiNotice: string;
  assetPreviewUrls: Record<string, string>;
  selectedStemParts: SelectableStemPart[];
  instrumentConfirmed: boolean;
  onUpdateProject: (patch: Partial<SongProject>) => void;
  onClearYoutubeError: () => void;
  onImportFromYouTube: () => void;
  onImportAudio: (file: File) => void;
  onImportAttachment: (file: File) => void;
  onImportStem: (part: SelectableStemPart, file: File) => void;
  onDeleteAsset: (assetId: string) => void;
  onLoadAssetPreview: (asset: TrackAsset) => Promise<string | null>;
  onToggleStemPart: (part: SelectableStemPart) => void;
  onConfirmInstruments: () => void;
  onStartAnalysis: () => void;
  onNavigate: (view: AppView) => void;
}

export function DashboardView({
  project,
  effectiveRhythm,
  selectedAsset,
  apiSongReady,
  youtubeBusy,
  youtubeError,
  apiNotice,
  assetPreviewUrls,
  selectedStemParts,
  instrumentConfirmed,
  onUpdateProject,
  onClearYoutubeError,
  onImportFromYouTube,
  onImportAudio,
  onImportAttachment,
  onImportStem,
  onDeleteAsset,
  onLoadAssetPreview,
  onToggleStemPart,
  onConfirmInstruments,
  onStartAnalysis,
  onNavigate,
}: DashboardViewProps) {
  const [previewAsset, setPreviewAsset] = useState<TrackAsset | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const openPreview = async (asset: TrackAsset) => {
    setPreviewAsset(asset);
    setPreviewText(null);
    setPreviewUrl(asset.localUrl ?? assetPreviewUrls[asset.id] ?? null);
    setPreviewBusy(true);
    try {
      const url = asset.localUrl ?? assetPreviewUrls[asset.id] ?? (await onLoadAssetPreview(asset));
      setPreviewUrl(url);
      if (url && (asset.kind === "lyrics" || asset.kind === "analysis" || asset.mimeType.startsWith("text/") || asset.mimeType.includes("json"))) {
        const res = await fetch(url);
        if (res.ok) setPreviewText((await res.text()).slice(0, 20000));
      }
    } finally {
      setPreviewBusy(false);
    }
  };

  const attachments = project.assets.filter((asset) => asset.id !== project.sourceAssetId);
  const hasManualOverride = Boolean(
    project.manualRhythmOverrides &&
      (project.manualRhythmOverrides.bpmOverride !== null ||
        project.manualRhythmOverrides.beatOffsetMs !== 0 ||
        project.manualRhythmOverrides.meterOverride !== null),
  );

  return (
    <div className="workspace-grid">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="kicker">SOURCE</p>
            <h2>曲を登録</h2>
          </div>
          <span className="badge neutral">{apiSongReady ? "API同期中" : "ローカル"}</span>
        </div>

        <div className="meta-edit-grid">
          <label className="field-label">
            曲名
            <input
              value={project.title}
              onChange={(event) => onUpdateProject({ title: event.target.value })}
              placeholder="曲タイトル"
            />
          </label>
          <label className="field-label">
            アーティスト
            <input
              value={project.artist}
              onChange={(event) => onUpdateProject({ artist: event.target.value })}
              placeholder="アーティスト名"
            />
          </label>
        </div>

        <label className="field-label">
          YouTube URL
          <input
            value={project.youtubeUrl}
            onChange={(event) => {
              onClearYoutubeError();
              onUpdateProject({ youtubeUrl: event.target.value });
            }}
            placeholder="https://www.youtube.com/watch?v=..."
          />
        </label>
        <div className="youtube-import-row">
          <button
            className="secondary"
            disabled={!apiSongReady || youtubeBusy || !project.youtubeUrl.trim()}
            onClick={onImportFromYouTube}
          >
            {youtubeBusy ? "取得中…" : "YouTubeから取り込む"}
          </button>
          {!apiSongReady && <small>ログイン後、API接続が完了すると取得できます。</small>}
        </div>
        {youtubeError && <p className="error-text">{youtubeError}</p>}
        {apiNotice && <p className="notice-text">{apiNotice}</p>}

        <label className="field-label">
          音源ファイル（WAV / MP3 / M4A）
          <input
            type="file"
            accept="audio/*"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onImportAudio(file);
            }}
          />
        </label>
        {selectedAsset && (
          <div className="file-row">
            <span className="file-icon">♫</span>
            <div className="file-row-body">
              <strong>{selectedAsset.name}</strong>
              <small>
                {formatBytes(selectedAsset.bytes)} · {selectedAsset.source === "youtube" ? "YouTube取得音源" : "アップロード音源"} · 再生可能
              </small>
            </div>
            <button className="tiny-button danger" onClick={() => onDeleteAsset(selectedAsset.id)}>
              削除
            </button>
          </div>
        )}

        <label className="field-label">
          曲の資料（PNG / JPG / 歌詞 / JSON / PDF等）
          <input
            type="file"
            accept="image/*,.txt,.md,.json,.pdf"
            multiple
            onChange={(event) => {
              Array.from(event.target.files ?? []).forEach(onImportAttachment);
              event.currentTarget.value = "";
            }}
          />
        </label>

        {attachments.length > 0 && (
          <div className="asset-list">
            {attachments.map((asset) => {
              const thumbUrl = asset.kind === "image" ? (asset.localUrl ?? assetPreviewUrls[asset.id]) : null;
              return (
                <div className="asset-row" key={asset.id}>
                  <span className="asset-kind">{assetKindLabel(asset.kind)}</span>
                  <div className="asset-main">
                    {thumbUrl && <img className="asset-thumb" src={thumbUrl} alt={asset.name} />}
                    <strong>{asset.name}</strong>
                  </div>
                  <div className="asset-actions">
                    <small>{formatBytes(asset.bytes)}</small>
                    <button className="tiny-button" onClick={() => void openPreview(asset)}>表示</button>
                    <button className="tiny-button danger" onClick={() => onDeleteAsset(asset.id)}>削除</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="instrument-check-card">
          <strong>この曲に入っている楽器を確認</strong>
          <p>自動分離や解析の前に、実際の曲に含まれるパートを確認してください。選択したパートだけをステム登録・将来の分離対象にします。</p>
          <div className="instrument-checks">
            {selectableStemParts.map(([part, label]) => (
              <label key={part}>
                <input
                  type="checkbox"
                  checked={selectedStemParts.includes(part)}
                  onChange={() => onToggleStemPart(part)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <button className="secondary" disabled={selectedStemParts.length === 0} onClick={onConfirmInstruments}>
            {instrumentConfirmed ? "編成を確認済み" : "この編成で確定"}
          </button>
        </div>

        {instrumentConfirmed && (
          <div className="stem-upload-grid">
            <strong>確認済みパートのステム音源（任意）</strong>
            {selectableStemParts
              .filter(([part]) => selectedStemParts.includes(part))
              .map(([part, label]) => {
                const existingStem = project.stems.find((stem) => stem.part === part);
                return (
                  <label key={part}>
                    <span>{label}</span>
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) onImportStem(part, file);
                      }}
                    />
                    {existingStem && (
                      <div className="stem-registered-row">
                        <small>登録済み ({formatBytes(existingStem.bytes)})</small>
                        <button
                          type="button"
                          className="tiny-button danger"
                          onClick={(event) => {
                            event.preventDefault();
                            onDeleteAsset(existingStem.id);
                          }}
                        >
                          削除
                        </button>
                      </div>
                    )}
                  </label>
                );
              })}
          </div>
        )}

        <div className="button-row">
          <button className="primary" onClick={onStartAnalysis}>解析を開始</button>
          <button className="secondary" onClick={() => onNavigate("analysis")}>解析状態を見る</button>
        </div>
        <div className="quick-actions">
          <strong>次に触る</strong>
          <button onClick={() => onNavigate("practice")}>▶ 練習プレイヤーを開く</button>
          <button onClick={() => onNavigate("lyrics")}>歌詞・セクションを編集</button>
        </div>
        <p className="hint">音源・資料は曲単位で管理します。自動stem分離・文字起こし・自動コード推定はバックエンド未接続のため、現在は登録済み音源・手入力データで動作します。</p>
      </section>

      <section className="panel panel-accent">
        <div className="panel-heading">
          <div>
            <p className="kicker">RHYTHM QUALITY</p>
            <h2>クリック検証</h2>
          </div>
          <span className={`badge ${effectiveRhythm.status === "needs_review" ? "review" : effectiveRhythm.status === "failed" ? "error" : "good"}`}>
            {statusLabel(effectiveRhythm.status)}
          </span>
        </div>
        <div className="quality-number">
          <strong>{effectiveRhythm.overallMedianDeviationMs?.toFixed(3) ?? "—"}</strong>
          <span>ms · 全体中央値</span>
        </div>
        <div className="metric-grid">
          <div>
            <span>実効BPM {hasManualOverride ? "(手動補正中)" : "(解析値)"}</span>
            <strong>{formatBpm(effectiveRhythm.globalBpm)}</strong>
          </div>
          <div>
            <span>最大偏差</span>
            <strong>{effectiveRhythm.overallMaxDeviationMs?.toFixed(3) ?? "—"} ms</strong>
          </div>
          <div>
            <span>検証窓</span>
            <strong>10秒ごと ({effectiveRhythm.windows.length}窓)</strong>
          </div>
          <div>
            <span>時刻分解能</span>
            <strong>{(effectiveRhythm.timeResolutionSec * 1000).toFixed(4)} ms</strong>
          </div>
        </div>
        {project.audioMeta?.warnings && project.audioMeta.warnings.length > 0 && (
          <div className="warning-box">
            <strong>実測メタデータの注意</strong>
            {project.audioMeta.warnings.map((warning, idx) => (
              <p key={idx}>{warning}</p>
            ))}
          </div>
        )}
        <button className="link-button" onClick={() => onNavigate("analysis")}>
          10秒窓の内訳・手動補正を確認 →
        </button>
      </section>

      {previewAsset && (
        <div className="modal-backdrop" onClick={() => setPreviewAsset(null)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <p className="kicker">{assetKindLabel(previewAsset.kind)}</p>
                <h3>{previewAsset.name}</h3>
              </div>
              <button className="secondary" onClick={() => setPreviewAsset(null)}>閉じる</button>
            </div>
            {previewBusy && <p className="muted">資料を読み込んでいます…</p>}
            {!previewBusy && previewAsset.kind === "image" && previewUrl && (
              <img className="modal-image" src={previewUrl} alt={previewAsset.name} />
            )}
            {!previewBusy && previewText !== null && (
              <pre className="modal-text">{previewText}</pre>
            )}
            {!previewBusy && previewAsset.kind !== "image" && previewText === null && previewUrl && (
              <div className="modal-link-box">
                <p className="muted">このファイル形式は別タブで表示できます。</p>
                <a className="primary inline-link" href={previewUrl} target="_blank" rel="noreferrer">
                  新しいタブで開く
                </a>
              </div>
            )}
            {!previewBusy && !previewUrl && (
              <p className="error-text">署名URLを取得できませんでした。ログイン後に再試行してください。</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
