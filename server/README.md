# PulseRoom API（認証なし土台）

PulseRoom専用のローカルAPI土台です。許可メールアドレスと署名セッションによる認証を追加できる構成にしています。

## 起動

```bash
node server/index.mjs
```

既定ポートは `8787` です。保存先は `server/data/pulseroom.json` です。

## 認証設定

次の環境変数を設定すると、`/api/songs` などのデータAPIが許可リスト認証になります。

```bash
export PULSEROOM_ALLOWED_EMAILS="owner@example.com,friend@example.com"
export PULSEROOM_AUTH_SECRET="32文字以上のランダムな秘密値"
export PULSEROOM_DEV_LOGIN_CODE="開発確認用コード"
```

`POST /api/auth/login` に `email` と `code` を送ると、署名済みBearerセッションを返します。メール送信サービス未接続の段階では開発用コード方式です。本番ではメール送信・OAuthなどの正式なログインフローへ置き換えます。

## エンドポイント

- `GET /api/health`
- `GET /api/auth/status`
- `POST /api/auth/login`
- `GET /api/songs`
- `POST /api/songs`
- `GET /api/songs/:id`
- `PATCH /api/songs/:id`
- `POST /api/songs/:id/analysis`
- `GET /api/jobs/:id`

現在は曲メタデータ、歌詞、セクション、コード、楽器編成確認結果、解析ジョブの状態を保存します。音源バイナリのprivate storage、YouTube取得、実音源解析、ステム分離は次の接続対象です。

本番公開前には開発用ログインコードをメール送信またはOAuthへ置き換え、HTTPS、秘密値管理、CSRF対策、レート制限を追加してください。
