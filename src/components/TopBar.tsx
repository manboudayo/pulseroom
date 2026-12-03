import type { ApiStatus } from "../api/client";

type Props = {
  apiStatus: ApiStatus;
  authToken: string | null;
  onLogout: () => void;
};

/** ブランドとAPI接続状態・ログアウトのヘッダー。 */
export function TopBar({ apiStatus, authToken, onLogout }: Props) {
  return (
    <header className="topbar">
      <div className="brand"><span className="brand-pulse">◌</span><div><strong>PulseRoom</strong><small>音楽練習ワークベンチ</small></div></div>
      <div className="access-pill"><span className="status-dot" /> 仲間内限定 · {apiStatus === "connected" ? "API接続済み" : apiStatus === "auth-required" ? "認証待ち" : "ローカル動作"}{authToken && <button className="tiny-button" onClick={onLogout}>ログアウト</button>}</div>
    </header>
  );
}
