# PulseRoom API

PulseRoom専用のローカルAPI土台です。許可メールアドレスと署名セッションによる認証を追加できる構成にしています。

## ファイル構成

| ファイル | 役割 |
|---|---|
| `index.mjs` | 配線だけ（設定・各モジュール・ルートの組み立てと起動） |
| `config.mjs` | 環境変数の読み込み、本番起動ガード、定数 |
| `http.mjs` | レスポンス/CORS/JSON読み取りなどの共通処理 |
| `auth.mjs` | セッショントークン、署名URLトークン、ログイン試行制限 |
| `store.mjs` | JSON永続化と、APIへ出す形（`storageKey` を隠す） |
| `storage.mjs` | ローカルディスクのprivate storage（差し替え口） |
| `worker.mjs` | 解析ジョブworker（ffprobeメタデータ、PCM envelope、暫定rhythm候補） |
| `analysis-inputs.mjs` | 解析対象asset、解析世代、入力snapshot、古いjobの無効化 |
| `routes/*.mjs` | `auth` / `files` / `songs` / `assets` / `jobs` のルート |

## 起動

```bash
node server/index.mjs
```

既定ポートは `8787` です。WebDev containerでは `PORT`（または `PULSEROOM_API_PORT`）を優先します。保存先は `server/data/pulseroom.json` です。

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
- `DELETE /api/songs/:id`（曲・音源ファイル・ジョブを削除）
- `POST /api/songs/:id/assets`（raw binary。`x-file-name` / `x-asset-kind` / `x-stem-part`。上限は環境変数で設定）
- `GET /api/songs/:id/assets/:assetId/url`（認証必須。期限付き署名URLを返す）
- `GET|HEAD /api/files/:token`（署名URLの実体。Bearer不要・Range対応。`<audio>`/`<img>`から直接使える）
- `DELETE /api/songs/:id/assets/:assetId`

署名URLはHMAC＋有効期限（既定1時間）で、メディア以外のMIMEは `attachment` で返します。`storageKey` はAPIレスポンスに含めません。`assets` / `stems` はアップロードAPIだけが書き換えられ、`PATCH /api/songs/:id` では無視されます（保存パス偽造の防止）。

## 本番設定

`PULSEROOM_ENV=production` では、認証設定・`PULSEROOM_ALLOWED_ORIGINS`・12文字以上のログインコードが無いと起動しません。CORSは許可Originだけに限定し、HTTPSはリバースプロキシ（またはホスティング側）で終端します。プロキシ配下では `PULSEROOM_TRUST_PROXY=1` と `PULSEROOM_PUBLIC_API_URL` を設定してください。認証未設定の開発モードは `127.0.0.1` のみで待ち受けます。ログイン失敗は同一IPで10分に5回までです。

## 解析ジョブ（worker）

`POST /api/songs/:id/analysis` はジョブを作るだけで、処理は `server/worker.mjs` が1件ずつ実行します（HTTPリクエスト内では実行しません）。

- 全体ミックス（最後にアップロードした音源）と確認済みステムの duration / sample rate / channels / codec を `song.audioMeta` に保存（小数秒のまま保持）
- ステムと全体ミックスの長さ・サンプルレートのずれを `warnings` に記録
- 48kHz monoのPCMから100ms RMS/peak envelopeを `song.audioFeatures` に保存し、envelope autocorrelationによる小数BPM候補・暫定beat grid・10秒窓情報を `song.rhythm` に保存する
- 暫定rhythmの `tempo.status` と `quality.overall` は `low_confidence` または `insufficient_evidence` であり、最終BPM確定を意味しない。`tempoMap` とonsetベースの `windowValidation` は `not_implemented` のまま明示する
- ジョブ: `queued → running → succeeded | failed | superseded`、`progress` / `attempts` / `error` を持つ。タイムアウトのみ自動再試行（`PULSEROOM_JOB_MAX_ATTEMPTS`、既定3）。失敗は `POST /api/jobs/:id/retry` で再実行
- 解析中のジョブがある曲への再リクエストは、そのジョブを返す
- 同じ解析世代・同じ入力assetの完了済みjobは再利用する。音源またはstemの追加・置換・削除時は解析世代を進め、旧active jobを `superseded` にする
- 起動時に `running` のまま残ったジョブは `queued` に戻す
- onset抽出、複数ソースのonset合意、最終BPM確定、drift実測、ステム分離は未実装で、`result.pending` に残る。暫定候補と最終解析をstatusで混同しない
- ffprobeの場所は `PULSEROOM_FFPROBE_PATH`（既定 `ffprobe`）

## テスト

```bash
node --test server/test/unit.test.mjs server/test/api.test.mjs server/test/worker.test.mjs
```

workerのテストは `ffmpeg` / `ffprobe` が無い環境ではスキップされます。

現在は曲メタデータ、歌詞、セクション、コード、楽器編成確認結果、解析ジョブの状態を保存します。音源はローカルディスク（`server/storage.mjs`）に保存します。本番のオブジェクトストレージ置き換え、YouTube取得、実音源解析、ステム分離は次の接続対象です。

本番公開前には開発用ログインコードをメール送信またはOAuthへ置き換え、HTTPS、秘密値管理、CSRF対策、レート制限を追加してください。
