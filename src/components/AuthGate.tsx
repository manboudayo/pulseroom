// [役割] 画面: ログイン（メールアドレス＋ログインコード）
interface AuthGateProps {
  email: string;
  code: string;
  busy: boolean;
  error: string;
  onEmailChange: (value: string) => void;
  onCodeChange: (value: string) => void;
  onSubmit: () => void;
}

export function AuthGate({ email, code, busy, error, onEmailChange, onCodeChange, onSubmit }: AuthGateProps) {
  return (
    <div className="auth-gate">
      <div className="auth-card">
        <p className="kicker">PRIVATE WORKSPACE</p>
        <h2>PulseRoom にログイン</h2>
        <p className="muted">
          許可されたメンバーだけが曲データと音源を保存・解析できます。ログインコードは英数字を含む文字列に対応しています。
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <label className="field-label">
            メールアドレス
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="member@example.com"
            />
          </label>
          <label className="field-label">
            ログインコード（英数字対応）
            <input
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={code}
              onChange={(event) => onCodeChange(event.target.value)}
              placeholder="英数字のログインコードを入力"
            />
          </label>
          {error && <p className="error-text">{error}</p>}
          <button className="primary" type="submit" disabled={busy || !email.trim() || !code.trim()}>
            {busy ? "確認中…" : "ログイン"}
          </button>
        </form>
      </div>
    </div>
  );
}
