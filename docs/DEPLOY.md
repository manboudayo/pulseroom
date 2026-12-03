# PulseRoom 公開手順（Cloudflare）

構成は2つに分かれます。**Cloudflare Pagesは静的なFrontendだけ**を置けます。APIは常駐Node・ffprobe・書き込み可能なディスクが必要なので、Pagesでは動きません。

| 役割 | 置き場所 | 費用の目安 |
|---|---|---|
| Frontend (Vite/React) | Cloudflare Pages | 無料枠 |
| API (`server/index.mjs` + worker) | 常時起動できるマシン（自宅PC / VPS等）。ffprobe(FFmpeg)が必要 | 自宅PCなら0円 |
| APIのHTTPS公開 | Cloudflare Tunnel (`cloudflared`) | 無料 |

## 1. GitHubへpush

```bash
cd <手元のpulseroom>
git apply --check pulseroom-api-hardening.patch && git am pulseroom-api-hardening.patch
git push origin master
```

公開リポジトリです。`.env` や `server/data/` が履歴に無いか確認し、あれば `PULSEROOM_AUTH_SECRET` とログインコードを変更してください。

## 2. APIを起動してHTTPSで公開

```bash
# 環境変数（値は自分で決める。リポジトリに書かない）
export PULSEROOM_ENV=production
export PULSEROOM_ALLOWED_EMAILS="you@example.com"
export PULSEROOM_AUTH_SECRET="$(openssl rand -hex 32)"
export PULSEROOM_DEV_LOGIN_CODE="12文字以上のコード"
export PULSEROOM_ALLOWED_ORIGINS="https://<プロジェクト名>.pages.dev"
export PULSEROOM_PUBLIC_API_URL="https://<APIの公開URL>"
export PULSEROOM_TRUST_PROXY=1
node server/index.mjs
```

別ターミナルでTunnelを張ります。

- お試し: `cloudflared tunnel --url http://localhost:8787`（`trycloudflare.com` のランダムURL。再起動で変わるので恒久用ではない）
- 恒久: Cloudflareに登録したドメインで名前付きTunnelを作り、`https://api.<ドメイン>` → `http://localhost:8787` に向ける

`https://<APIの公開URL>/api/health` が `{"ok":true,...}` を返せばAPIは公開できています。

## 3. FrontendをCloudflare Pagesへ

1. Cloudflare → Workers & Pages → Pages → GitHubのリポジトリを接続
2. Build command: `pnpm install --no-frozen-lockfile && pnpm build`（pnpmが使えなければ `npm install && npm run build`）
3. Build output directory: `dist`
4. 環境変数（Build時）: `VITE_API_BASE_URL=https://<APIの公開URL>`

デプロイ後のURL（`https://<プロジェクト名>.pages.dev`）を、手順2の `PULSEROOM_ALLOWED_ORIGINS` に入れてAPIを再起動します。

## 注意

- `pnpm-workspace.yaml` の `allowBuilds: esbuild: set this to true or false` は未記入のプレースホルダに見えます。Pagesのビルドで依存インストールが失敗する場合は、`true` か `false` に直してください。
- APIを動かしているマシンが止まるとアプリは「ローカル動作」に戻ります（練習画面自体は使えます）。
- ログインは開発用コード方式のままです。仲間内で使う範囲を超える前にメール/OAuthへ置き換えてください。
