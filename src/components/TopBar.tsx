// [役割] 画面: 上部バー（BPM・保存状態・ログアウト・タブ切り替え）
import type { ApiStatus, AppView } from "../domain/app-state";
import type { RhythmAnalysis } from "../domain/music";
import { statusLabel } from "../lib/lyrics";
import { formatBpm } from "../lib/rhythm";

interface TopBarProps {
  view: AppView;
  deviceLabel: string;
  rhythm: RhythmAnalysis;
  apiStatus: ApiStatus;
  loggedIn: boolean;
  onNavigate: (view: AppView) => void;
  onLogout: () => void;
}

const API_STATUS_LABEL: Record<ApiStatus, string> = {
  connected: "API保存中",
  "auth-required": "要ログイン",
  offline: "ローカル保存",
};

export function TopBar({ view, deviceLabel, rhythm, apiStatus, loggedIn, onNavigate, onLogout }: TopBarProps) {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <div>
          <strong>PulseRoom</strong>
          <small>高精度クリック · 歌詞同期 · {deviceLabel}</small>
        </div>
      </div>
      <nav className="nav" aria-label="画面切替">
        <button className={view === "dashboard" ? "active" : ""} onClick={() => onNavigate("dashboard")}>曲ワークスペース</button>
        <button className={view === "analysis" ? "active" : ""} onClick={() => onNavigate("analysis")}>解析と10秒検証</button>
        <button onClick={() => onNavigate("practice")}>練習プレイヤー</button>
        <button className={view === "lyrics" ? "active" : ""} onClick={() => onNavigate("lyrics")}>歌詞・セクション</button>
      </nav>
      <div className="song-pill">
        <span>{formatBpm(rhythm.globalBpm)} BPM</span>
        <span className={`pill-status ${rhythm.status}`}>{statusLabel(rhythm.status)}</span>
        <span className={`pill-api ${apiStatus}`}>{API_STATUS_LABEL[apiStatus]}</span>
        {loggedIn && (
          <button className="pill-logout" onClick={onLogout}>
            ログアウト
          </button>
        )}
      </div>
    </header>
  );
}
