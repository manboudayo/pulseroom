import { useState } from "react";
import type { ManualRhythmOverrides, RhythmAnalysis, SongProject } from "../domain/music";
import { statusLabel } from "../lib/lyrics";
import { formatBpm, formatTime } from "../lib/rhythm";

interface AnalysisViewProps {
  project: SongProject;
  effectiveRhythm: RhythmAnalysis;
  apiSongReady: boolean;
  retryBusy: boolean;
  retryError: string;
  onStartAnalysis: () => void;
  onRetryJob: () => void;
  onUpdateManualOverrides: (next: ManualRhythmOverrides | null) => void;
}

export function AnalysisView({
  project,
  effectiveRhythm,
  apiSongReady,
  retryBusy,
  retryError,
  onStartAnalysis,
  onRetryJob,
  onUpdateManualOverrides,
}: AnalysisViewProps) {
  const [windowFilter, setWindowFilter] = useState<"all" | "review" | "pass">("all");
  const raw = project.rhythm;
  const overrides = project.manualRhythmOverrides ?? null;
  const [bpmDraft, setBpmDraft] = useState(() => String(overrides?.bpmOverride ?? effectiveRhythm.globalBpm));

  const patchOverrides = (patch: Partial<ManualRhythmOverrides>) => {
    const base: ManualRhythmOverrides = overrides ?? {
      bpmOverride: null,
      beatOffsetMs: 0,
      meterOverride: null,
      note: null,
      updatedAt: new Date().toISOString(),
    };
    onUpdateManualOverrides({
      ...base,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  };

  const stepBpm = (delta: number) => {
    const current = overrides?.bpmOverride ?? raw.globalBpm;
    const next = Math.max(20, Math.min(320, Number((current + delta).toFixed(3))));
    setBpmDraft(String(next));
    patchOverrides({ bpmOverride: next });
  };

  const applyBpmDraft = () => {
    const parsed = Number(bpmDraft);
    if (!Number.isFinite(parsed) || parsed < 20 || parsed > 320) return;
    patchOverrides({ bpmOverride: Number(parsed.toFixed(3)) });
  };

  const filteredWindows = effectiveRhythm.windows.filter((w) => {
    if (windowFilter === "all") return true;
    return w.status === windowFilter;
  });

  const canRetry = Boolean(apiSongReady && project.analysisJobId && raw.status === "failed");

  return (
    <section className="analysis-layout">
      <div className="analysis-stack">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="kicker">ANALYSIS JOB</p>
              <h2>全音源からリズムを検証</h2>
            </div>
            <span className={`badge ${raw.status === "needs_review" ? "review" : raw.status === "failed" ? "error" : "good"}`}>
              {statusLabel(raw.status)}
            </span>
          </div>
          <div className="analysis-strip">
            <div>
              <span>解析原値 BPM</span>
              <strong>{formatBpm(raw.globalBpm)}</strong>
            </div>
            <div>
              <span>実効 BPM</span>
              <strong>{formatBpm(effectiveRhythm.globalBpm)}</strong>
            </div>
            <div>
              <span>ドリフト</span>
              <strong>{effectiveRhythm.driftMs !== null ? `${effectiveRhythm.driftMs.toFixed(2)} ms` : "—"}</strong>
            </div>
          </div>
          <p className="muted">
            全体ミックスと確認済みステムから10ms単位のオンセットフラックスを抽出し、複数ソース合意で小数BPM候補と10秒窓偏差を計算します。自動stem分離・確定テンポマップは未実装のため、暫定結果を確認して必要なら下で手動補正してください。
          </p>
          <div className="progress-bar">
            <span style={{ width: raw.status === "analyzing" ? "58%" : raw.status === "queued" ? "14%" : "100%" }} />
          </div>
          <p className="hint">{raw.note}</p>
          {retryError && <p className="error-text">{retryError}</p>}
          <div className="button-row">
            <button className="primary" onClick={onStartAnalysis}>解析を再実行</button>
            {canRetry && (
              <button className="secondary" disabled={retryBusy} onClick={onRetryJob}>
                {retryBusy ? "再試行中…" : "失敗ジョブを再試行 (Retry)"}
              </button>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <p className="kicker">MANUAL OVERRIDE (NON-DESTRUCTIVE)</p>
              <h2>手動補正（解析原値と分離保存）</h2>
            </div>
            <span className={`badge ${overrides ? "review" : "neutral"}`}>
              {overrides ? "手動補正あり" : "解析原値のまま"}
            </span>
          </div>

          <div className="override-grid">
            <div>
              <label className="field-label">
                BPM 手動上書き（原値: {formatBpm(raw.globalBpm)}）
                <div className="bpm-input-row">
                  <input
                    type="number"
                    min="20"
                    max="320"
                    step="0.01"
                    value={bpmDraft}
                    onChange={(event) => setBpmDraft(event.target.value)}
                    onBlur={applyBpmDraft}
                  />
                  <button type="button" className="secondary" onClick={applyBpmDraft}>適用</button>
                </div>
              </label>
              <div className="step-pill-row">
                <button type="button" className="mini-button" onClick={() => stepBpm(-1)}>-1</button>
                <button type="button" className="mini-button" onClick={() => stepBpm(-0.1)}>-0.1</button>
                <button type="button" className="mini-button" onClick={() => stepBpm(-0.01)}>-0.01</button>
                <button type="button" className="mini-button" onClick={() => stepBpm(0.01)}>+0.01</button>
                <button type="button" className="mini-button" onClick={() => stepBpm(0.1)}>+0.1</button>
                <button type="button" className="mini-button" onClick={() => stepBpm(1)}>+1</button>
              </div>
            </div>

            <div>
              <label className="field-label">
                拍位相オフセット微調整 ({(overrides?.beatOffsetMs ?? 0).toFixed(1)} ms)
                <input
                  type="range"
                  min="-250"
                  max="250"
                  step="0.5"
                  value={overrides?.beatOffsetMs ?? 0}
                  onChange={(event) => patchOverrides({ beatOffsetMs: Number(event.target.value) })}
                />
              </label>
              <div className="setting-row">
                <span>拍子の上書き</span>
                <div className="segmented">
                  {([
                    [3, 4],
                    [4, 4],
                    [6, 8],
                  ] as const).map(([num, den]) => {
                    const active = effectiveRhythm.meter.numerator === num && effectiveRhythm.meter.denominator === den;
                    return (
                      <button
                        key={`${num}/${den}`}
                        type="button"
                        className={active ? "active" : ""}
                        onClick={() => patchOverrides({ meterOverride: { numerator: num, denominator: den } })}
                      >
                        {num}/{den}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {raw.candidates && raw.candidates.length > 0 && (
            <div className="candidate-list">
              <strong>サーバー推定テンポ候補（タップで手動補正に反映）</strong>
              <div className="candidate-chips">
                {raw.candidates.slice(0, 6).map((cand, idx) => (
                  <button
                    key={`${cand.bpm}-${idx}`}
                    type="button"
                    className="candidate-chip"
                    onClick={() => {
                      setBpmDraft(String(cand.bpm));
                      patchOverrides({ bpmOverride: cand.bpm });
                    }}
                  >
                    <b>{formatBpm(cand.bpm)} BPM</b>
                    <small>
                      {cand.relation === "double" ? "倍テンポ" : cand.relation === "half" ? "半テンポ" : cand.relation === "primary" ? "第1候補" : "候補"} · {(cand.score * 100).toFixed(0)}%
                    </small>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="button-row">
            <button
              type="button"
              className="secondary"
              disabled={!overrides}
              onClick={() => {
                setBpmDraft(String(raw.globalBpm));
                onUpdateManualOverrides(null);
              }}
            >
              解析原値へリセット
            </button>
          </div>
        </section>

        {project.audioMeta && (
          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="kicker">FFPROBE METADATA</p>
                <h2>実音源メタデータ</h2>
              </div>
              <span className="badge neutral">{project.audioMeta.main.codec ?? "audio"}</span>
            </div>
            <div className="metric-grid">
              <div>
                <span>サンプルレート</span>
                <strong>{project.audioMeta.main.sampleRate ? `${project.audioMeta.main.sampleRate.toLocaleString()} Hz` : "—"}</strong>
              </div>
              <div>
                <span>チャンネル</span>
                <strong>{project.audioMeta.main.channels ?? "—"} ch ({project.audioMeta.main.channelLayout ?? "—"})</strong>
              </div>
              <div>
                <span>実測長</span>
                <strong>{project.audioMeta.main.durationSec !== null ? formatTime(project.audioMeta.main.durationSec) : "—"}</strong>
              </div>
              <div>
                <span>登録ステム数</span>
                <strong>{Object.keys(project.audioMeta.stems ?? {}).length} 本</strong>
              </div>
            </div>
            {project.audioMeta.warnings.length > 0 && (
              <div className="warning-box">
                <strong>メタデータ警告</strong>
                {project.audioMeta.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <p className="kicker">10-SECOND WINDOWS</p>
            <h2>ズレの内訳</h2>
          </div>
          <span className="badge neutral">{filteredWindows.length} / {effectiveRhythm.windows.length} windows</span>
        </div>
        <div className="segmented window-filter">
          <button type="button" className={windowFilter === "all" ? "active" : ""} onClick={() => setWindowFilter("all")}>すべて</button>
          <button type="button" className={windowFilter === "review" ? "active" : ""} onClick={() => setWindowFilter("review")}>要確認</button>
          <button type="button" className={windowFilter === "pass" ? "active" : ""} onClick={() => setWindowFilter("pass")}>Pass</button>
        </div>
        <div className="window-list">
          {filteredWindows.map((window) => (
            <div className="window-row" key={window.startSec}>
              <div className="window-time">
                {formatTime(window.startSec)}
                <small>– {formatTime(window.endSec)}</small>
              </div>
              <div className="window-bar">
                <span className={window.status} style={{ width: `${Math.min(100, (window.p95DeviationMs ?? 0) * 6 + 6)}%` }} />
              </div>
              <div className={`window-status ${window.status}`}>
                {window.medianDeviationMs !== null ? `${window.medianDeviationMs.toFixed(2)} ms` : "—"}
              </div>
            </div>
          ))}
        </div>
        <div className="legend">
          <span><i className="dot pass" /> pass ≤ 5ms</span>
          <span><i className="dot review" /> review</span>
          <span><i className="dot insufficient" /> insufficient</span>
        </div>
      </section>
    </section>
  );
}
