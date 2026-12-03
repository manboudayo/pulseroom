import type { PulseRoomSync } from "../hooks/usePulseRoomSync";

type Props = Pick<PulseRoomSync, "authEmail" | "setAuthEmail" | "authCode" | "setAuthCode" | "authBusy" | "authError" | "login">;

/** 認証が必要なときだけ表示されるログイン画面。 */
export function AuthPanel({ authEmail, setAuthEmail, authCode, setAuthCode, authBusy, authError, login }: Props) {
  return (
    <section className="panel auth-panel"><div className="panel-heading"><div><p className="kicker">PRIVATE ACCESS</p><h2>PulseRoomにログイン</h2></div><span className="badge review">認証が必要</span></div><p className="muted">許可されたメールアドレスと、管理者から受け取ったログインコードを入力してください。認証前もローカル練習画面は利用できますが、API保存はログイン後に有効になります。</p><div className="auth-form"><label className="field-label">メールアドレス<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" /></label><label className="field-label">ログインコード<input inputMode="numeric" value={authCode} onChange={(event) => setAuthCode(event.target.value)} placeholder="管理者から届いたコード" autoComplete="one-time-code" /></label><button className="primary" disabled={authBusy || !authEmail || !authCode} onClick={() => void login()}>{authBusy ? "確認中…" : "ログイン"}</button></div>{authError && <p className="error-text">{authError}</p>}<p className="hint">現在は開発用コード方式です。本番ではメール送信またはOAuthへ置き換えます。</p></section>
  );
}
