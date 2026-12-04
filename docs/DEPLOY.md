# PulseRoom 公開手順

**`Dockerfile` を1つ動かすだけで、画面・API・解析ワーカーが全部動きます。** 外から渡すのは環境変数だけです。構成とつなぎ目は [ARCHITECTURE.md](ARCHITECTURE.md) を見てください。

## 1. 公開前（自分で用意するもの）

1. GitHub の default branch を `main` にする（`master` は古い）。
2. 次の2つを作る（PowerShell で1行ずつ実行し、出てきた文字列を控える。リポジトリには書かない）。

```powershell
# PULSEROOM_AUTH_SECRET（64文字）
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
# 自分のログインコード（16文字）
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 16 | ForEach-Object { [char]$_ })
```

## 2. 公開（Manus にやってもらうこと）

| 項目 | 値 |
|---|---|
| ビルド | リポジトリ直下の `Dockerfile`。ビルド引数 `STEM_SEPARATION=demucs`（自動ステム分離を入れる。不要なら付けない） |
| ポート | `3000`（`PORT` が渡されればそちらを使う） |
| ヘルスチェック | `GET /api/health` |
| ルーティング | すべてのパスをこのコンテナへ（`/api/*` も画面も同じコンテナが返す） |
| データベース | Managed MySQL を有効にして `DATABASE_URL` を渡す |
| ファイル保存 | Manus Private Object Storage を有効にして `MANUS_API_URL` ・ `MANUS_API_KEY` を渡す |
| 公開範囲 | owner または team_only のまま |
| マシン | 自動ステム分離を入れる場合、メモリ4GB以上（分離中に2〜3GB使う） |

渡す環境変数（secret として登録）：

| 変数 | 値 |
|---|---|
| `PULSEROOM_AUTH_SECRET` | 1. で作った64文字 |
| `PULSEROOM_LOGIN_CODES` | `自分のメール:自分のコード` |
| `PULSEROOM_TRUST_PROXY` | `1` |
| `DATABASE_URL` ・ `MANUS_API_URL` ・ `MANUS_API_KEY` | Manus が用意する値 |

`PULSEROOM_ENV=production` ・ `PULSEROOM_SAME_ORIGIN=1` ・ `PULSEROOM_STATIC_DIR` ・ ポートは `Dockerfile` に入っています。足りない設定があると、サーバーは理由をログに出して起動しません。

## 3. 公開後の確認

1. `https://<公開URL>/api/health` を開き、次の3つを確認する。
   - `"auth":"allowlist"`（ログインが有効）
   - `"store":"mysql"`（曲とジョブが残る）
   - `"storage":"manus-private"`（音源が残る）
2. `https://<公開URL>/` を開き、ログイン画面が出ることを確認する。
3. 音源を1つアップロードして解析し、再デプロイ（または再起動）しても曲と音源が残って再生できることを確認する。
4. YouTube の取り込みを1曲試す（この確認は公開環境でしかできません）。

## 4. 友達を追加する

`PULSEROOM_LOGIN_CODES` に `,友達のメール:友達のコード` を足して再デプロイするだけです。コードは12文字以上にしてください。1人のコードを変えると、その人だけがログアウトされます。

## 5. 別の置き方（WebDev hybrid）

画面を WebDev の静的ホスティング（`pnpm run build` → `dist/`）、`/api/*` だけをコンテナに送る構成でも動きます。コンテナに `dist/` が無ければ、サーバーは API だけを返します。通常は 2. の1コンテナ構成の方が設定が少なく、つなぎ間違いが起きません。

## 6. 自動ステム分離（任意・あとから追加でよい）

既定ではオフです。オンにすると、解析のときに曲をドラム・ベース・ボーカル・その他へ自動で分けます。分けた音は、パートごとのノリの測定と拍の基準に使い、解析が終わったら消します（保存しません）。

- 入れ方：ビルド時に `--build-arg STEM_SEPARATION=demucs` を付けるだけです。Python・CPU版PyTorch・Demucs・モデルの重みが入り、環境変数も自動で設定されます。イメージは約1.5GB増えます。ギター・ピアノも分けたいときは、さらに `--build-arg DEMUCS_MODEL=htdemucs_6s` を付けます
- 手で入れる場合：コンテナに Python 3 と `pip install demucs`
- 環境変数：
  - `PULSEROOM_STEM_SEPARATION=demucs`（これでオン）
  - `PULSEROOM_DEMUCS_PYTHON=python3`（demucs を入れた Python）
  - `PULSEROOM_DEMUCS_MODEL=htdemucs`（`htdemucs_6s` にするとギター・ピアノも分けます）
  - `PULSEROOM_DEMUCS_TIMEOUT_SEC=1800`
- 時間：CPUだけだと、4分の曲で6〜8分ほどかかります（解析ジョブはバックグラウンドで進みます）
- 失敗しても解析自体は成功し、「自動ステム分離に失敗しました（理由）」という警告が出るだけです
- ライセンス：Demucs のコードは MIT です。モデルの重みは非商用とする情報がありますが、PulseRoom は仲間内だけで使い商用利用しないので問題ありません

## 注意

- Docker 内の JSON ファイルとローカルディスクは、再起動で消えます。`DATABASE_URL` と `MANUS_API_URL` / `MANUS_API_KEY` が揃っていない環境では、データが残る前提にしないでください。
- Manus Private Object Storage にはファイル削除のAPIがありません。アセットを削除しても、ストレージ上のファイルは残ります（容量に注意）。
- ログインはメール＋コード方式です。仲間内の範囲を超える前に、メール送信や OAuth のログインへ切り替えてください。
