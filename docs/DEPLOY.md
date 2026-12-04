# PulseRoom 公開手順（WebDev hybrid）

WebDevではFrontendの静的出力とNode APIを同一Originのhybrid構成にできます。`/api/*` はNodeコンテナ、その他の画面と静的ファイルはViteの`dist/`へ送ります。

永続化は環境変数で切り替わります（`server/store.mjs` / `server/storage.mjs`）。

- `DATABASE_URL` あり → Managed MySQL（TiDB）に曲・ジョブを保存。なし → コンテナ内のJSONファイル（再起動で消える）
- `MANUS_API_URL` と `MANUS_API_KEY` あり → Manus Private Object Storage（`private/` prefix）に音源を保存。なし → コンテナ内のローカルディスク（再起動で消える）

**本番公開では3つとも設定されていることを必ず確認してください。** どれか1つでも欠けると、その部分は再起動・再デプロイで消えます。公開範囲は owner 限定のまま運用します。

| 役割 | 置き場所 | 費用の目安 |
|---|---|---|
| Frontend (Vite/React) | WebDev static build (`dist/`) | WebDev |
| API/worker (`server/index.mjs`) | WebDev container (`Dockerfile`) + FFmpeg | WebDev |
| 曲/jobの永続化 | Managed Database（`DATABASE_URL`） | WebDev usage |
| 音源ファイルの永続化 | Manus Private Object Storage（`MANUS_API_URL` / `MANUS_API_KEY`） | WebDev usage |

## WebDev設定

Static build: `corepack pnpm install --frozen-lockfile && corepack pnpm run build`、output: `dist`。
Container health path: `/api/health`。Published routesは`/api/*`をserver、`/*`をstatic SPA fallbackにします。

`VITE_API_BASE_URL`を空にすると同一Origin `/api`を使います。ローカルViteでは`/api`を`http://127.0.0.1:8787`へproxyします。

## 本番secretとアクセス制限

```bash
# 環境変数（値は自分で決める。リポジトリに書かない）
export PULSEROOM_ENV=production
export PULSEROOM_ALLOWED_EMAILS="you@example.com"
export PULSEROOM_AUTH_SECRET="$(openssl rand -hex 32)"
export PULSEROOM_DEV_LOGIN_CODE="12文字以上のコード"
# 同一Origin hybrid公開ではDockerfileのPULSEROOM_SAME_ORIGIN=1を使用するため、通常は不要
# 外部OriginからAPIを呼ぶ場合だけ、公開Originを完全一致で指定する
# export PULSEROOM_ALLOWED_ORIGINS="https://<WebDev公開Origin>"
export PULSEROOM_TRUST_PROXY=1
```

WebDevのsecret管理へ登録し、サイトvisibilityはownerまたはteam_onlyを維持します。Dockerfileは同一Originモードを有効化し、外部Originを許可する場合だけ`PULSEROOM_ALLOWED_ORIGINS`を追加します。

`PULSEROOM_PUBLIC_API_URL`を設定する場合は、サイトの同一Originを指定します。

`GET /api/health`は認証不要のhealth check、曲・資料・解析job APIはBearerセッション必須です。signed playbackは期限付きHMAC URLで、storage移行後も同じ認可境界を維持します。

## 注意

- ログインは開発用コード方式のままです。仲間内で使う範囲を超える前にメール/OAuthへ置き換えてください。
- DockerコンテナのJSON/local diskは永続保証されません。上記3つの環境変数が揃っていない環境では、再起動をまたぐデータ保存を前提にしないでください。
- 公開後の確認：音源を1つアップロード → 再デプロイ（または再起動）→ 曲と音源が残っていて再生できることを確認する。
- Manus Private Object Storage のランタイムAPIにはオブジェクト削除がありません。アセット削除はDBレコードとローカルキャッシュを消すだけで、ストレージ上のファイルは残ります（容量・課金に注意）。
- YouTube取込は認証済みAPIからyt-dlpで単一動画URLだけを取得し、既存のprivate storage・音声解析jobへ接続します。Dockerfileにはffmpegとyt-dlpを含めていますが、公開環境での実取得確認、YouTube側仕様変更への追従、永続storage移行は未完了です。
