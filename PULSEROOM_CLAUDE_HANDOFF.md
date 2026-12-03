# PulseRoom — Claude引き継ぎ資料

作成日: 2026-12-03

## 1. プロジェクトの目的

PulseRoomは、本人と仲間内数人がバンド練習に使う音楽練習ワークベンチである。SlotScopeとは完全に別アプリであり、コード、公開URL、設定、データを共有しない。

曲ごとに音源、YouTube URL、歌詞、画像、PDF、解析JSONなどの資料をまとめ、音源解析、BPM・拍グリッド・クリック、ステム再生、歌詞タイムテーブル、セクション、コード表示を一体化する。最終目標は、練習中にスマホを触らず、歌詞とコードを最優先で見ながら、全体音源・パート別ステム・クリックを同期再生できること。

## 2. 絶対に守る設計原則

1. `/home/ubuntu/slotscope` は変更禁止。PulseRoomは `/home/ubuntu/music-practice` だけを編集する。
2. PulseRoomは一般公開を目的にしない。許可メールアドレスの仲間内限定にする。
3. ユーザーが提供した歌詞を正本とし、自動文字起こしは候補生成に限定する。
4. BPMは整数に丸めず小数を保持する。内部時刻はサンプル位置または十分な小数精度で保持する。
5. 拍推定はスネアだけに依存せず、全体ミックス、ドラム、ベース、ギター、ピアノ、シンセ、ボーカル、低域・中域・高域の特徴を統合する。
6. ドラムがない区間でも前後の拍グリッドを補間してクリックを継続する。
7. クリックはアクセントなし、均一音色・均一音量を基本とする。
8. 10秒窓ごとに中央値、p95、最大偏差、ドリフト、欠落を検証する。
9. 曲に実際に含まれる楽器をユーザーが確定し、確認済みパートだけをステム登録・分離対象にする。
10. 練習画面では設定を隠し、歌詞・コードを大きく表示する。縦横切替とタッチ操作を優先する。

## 3. 技術構成

- Frontend: Vite + React 19 + TypeScript
- Frontend entry: `src/main.tsx`
- Main UI: `src/App.tsx`
- Styles: `src/styles.css`
- Domain types: `src/domain/music.ts`
- Rhythm/demo analysis: `src/lib/rhythm.ts`
- Local API: Node.js標準ライブラリのみ、`server/index.mjs`
- Local API default port: 8787
- Vite dev/preview port: 3001
- Local persistence fallback: browser localStorage
- API persistence currently: JSON file (`server/data/pulseroom.json` by default)
- API file storage: `server/data/uploads/<song-id>/...`（本番private storageへの置き換え前提）

## 4. 起動・検証

```bash
cd /home/ubuntu/music-practice
pnpm install --no-frozen-lockfile
pnpm dev
# 別ターミナル
pnpm api
```

ビルドと型チェック:

```bash
./node_modules/.bin/tsc -b
node node_modules/vite/bin/vite.js build --config vite.config.ts
node --check server/index.mjs
```

Frontend API URLは `VITE_API_BASE_URL` で変更できる。未設定時は `http://localhost:8787`。

## 5. 認証

現状は本番メール送信/OAuthではなく、開発用ログインコード方式。APIに以下を設定するとallowlist認証が有効になる。

```bash
PULSEROOM_ALLOWED_EMAILS="owner@example.com,friend@example.com"
PULSEROOM_AUTH_SECRET="32文字以上のランダムな秘密値"
PULSEROOM_DEV_LOGIN_CODE="開発確認用コード"
```

認証エンドポイント:

- `GET /api/health`
- `GET /api/auth/status`
- `POST /api/auth/login` body `{email, code}`

ログイン成功時は署名済みBearerトークンを返し、Frontendが `localStorage` の `pulseroom:auth-token` に保存する。未認証でもローカル練習画面は使えるが、API同期は認証待ちになる。

本番化では、ログインコードをメール送信またはOAuthに置き換え、secretを環境変数/secret managerで管理し、レート制限、CSRF/CORS制限、HTTPS、トークン失効を追加する。

## 6. 現在実装済みのUI機能

- 曲タイトル、アーティスト、YouTube URL、音源ファイル登録
- WAV/MP3/M4Aのブラウザ試聴
- PNG/JPG/TXT/MD/JSON/PDF等の資料登録UI
- 歌詞貼り付けと空行ベースのセクション候補生成
- Aメロ 1、Aメロ 2、Bメロ 1、サビ 1、ラスサビ、間奏、Cメロ、アウトロ等の読みやすい命名
- 歌詞行ごとの開始秒・終了秒編集（小数秒）
- 手入力コードイベントの開始・終了秒登録
- 3/4、4/4、6/8のデモ拍子
- 小数BPM表示、サンプルレート、サンプル位置を持つドメイン型
- 10秒検証窓表示
- クリックON/OFF、均一クリック音、クリック音量
- なし/4拍/8拍カウントイン
- テンポ倍率、キーオフセット
- セクションループ
- 縦/横モード切替
- 歌詞/コード/歌詞＋コードの練習表示
- マイク入力レベル監視（自動拍追従は未実装）
- ボーカル、ドラム、ベース、ギター、ピアノ、シンセ、ストリングス、その他の編成確認
- 確定済みパートのみステム登録可能
- メイン音源とステムの同期再生・個別音量

## 7. 現在実装済みのAPI

曲:

- `GET /api/songs`
- `POST /api/songs`
- `GET /api/songs/:id`
- `PATCH /api/songs/:id`

解析ジョブ:

- `POST /api/songs/:id/analysis`
- `GET /api/jobs/:id`

バイナリ保存土台:

- `POST /api/songs/:id/assets`
- raw binary bodyを受信
- `x-file-name`、`x-asset-kind`、`x-stem-part`ヘッダーを使用
- 最大250MB
- `x-stem-part`指定時、曲のconfirmedStemPartsに含まれなければ拒否
- 保存メタデータにstorageKey、mimeType、bytes、partを記録

追加済み（2026-12-03）: `DELETE /api/songs/:id`、`DELETE /api/songs/:id/assets/:assetId`、`GET /api/songs/:id/assets/:assetId/url`（署名URL）、`GET|HEAD /api/files/:token`（Range対応）。詳細は `server/README.md`。

現在の解析ジョブは `server/worker.mjs` がffprobeメタデータ（duration / sample rate / channels / codec、ステムとのずれ警告）を `song.audioMeta` に保存するところまで。実際のFFmpeg/音声特徴量/BPM/ステム解析ワーカーは未接続。

## 8. 最優先の未実装項目

### A. APIを外部公開

現在の `localhost:8787` はスマホのPreviewからアクセスできない。PulseRoom専用の永続APIをPreviewから到達可能なHTTPS URLへ配置し、`VITE_API_BASE_URL`で接続する。SlotScopeのWebDevプロジェクトは使わない。

### B. 本番ストレージ

JSONファイルとローカル uploads を、private object storageまたはWebDevのprivate storageへ置き換える。曲IDごとの認可チェック、署名付き再生URL、削除、容量制限を追加する。

### C. 実音源処理

まずFFmpeg/ffprobeでduration、sample rate、channel、codecを取得し、次に解析ワーカーを作る。必要な出力:

- 小数BPM
- テンポマップ
- 拍子候補
- サンプル単位beatGrid
- 低/中/高域・オンセット特徴
- 全体ミックスと確認済みステムの合意
- 10秒窓ごとの偏差/欠落/ドリフト
- confidenceとneeds_review

### D. YouTube取り込み

URL形式の検証、取得経路の利用規約・許可範囲確認、非同期ジョブ、取得済み音源のprivate保存、失敗理由を設計する。Frontendだけで直接取得しない。

### E. ステム分離

確認済み楽器だけを対象に非同期ワーカーで実行する。重い処理はWebリクエスト内で行わず、job status/progress/attempts/errorを持つ。GPUやメモリ要件を確認し、必要なら専用worker環境に分離する。

### F. 歌詞/コード

ユーザー歌詞を正本として保存。自動認識は候補を出し、ユーザー確認後に確定。自動コード推定もconfidenceとsourceを保存し、手動値を上書きしない。

## 9. 重要な既知の問題

- CORSは `PULSEROOM_ALLOWED_ORIGINS` で制限済み。未設定かつ非production時のみ `*`。
- `PATCH /api/songs/:id` は `assets` / `stems` を無視する（サーバー管理）。Frontendが送っていた資料メタデータ同期は反映されなくなったため、アップロードAPI接続（次の作業）で置き換える。
- 開発用ログインコードは本番利用不可。
- APIの曲一覧をFrontendが読み込んで既存曲を選択するUIは未実装。現在はlocalStorageのdemo-songを基準に同期する。
- FrontendのローカルFile object URLはブラウザ固有で、APIにはメタデータしか自動同期されない。アップロードAPIとの自動接続が次の作業。
- 署名URLはAPI側のみ実装済み。Frontendはまだアップロード・署名URL再生に接続していない。
- workerはメタデータ取得のみ。BPM・拍グリッド・テンポマップ・特徴量・ステム分離は未実装（`job.result.pending`）。公開手順は `docs/DEPLOY.md`。
- マイクは入力レベル監視までで、リアルタイムBPM・拍・セクション追従は未実装。
- 自動コード推定、実ステム分離、YouTube処理は未接続。

## 10. GitHub/Claude引き継ぎルール

- Repository名候補: `pulseroom`
- Private repositoryを推奨
- `node_modules/`、`dist/`、`server/data/`、`.env*`、秘密鍵はcommitしない
- `PULSEROOM_AUTH_SECRET`、ログインコード、個人メールアドレスを公開しない
- Claudeにはこの資料と`CLAUDE.md`を最初に読ませる
- Claudeが編集する場合も `/home/ubuntu/slotscope`には触れない
- 変更後は必ず `tsc -b`、Vite build、`node --check server/index.mjs`を実行する

## 11. 推奨するClaudeへの最初の依頼

「このリポジトリの `PULSEROOM_CLAUDE_HANDOFF.md` と `CLAUDE.md` を読み、まず現状を壊さずにAPI公開方式を提案してください。SlotScopeは変更禁止です。いきなり大規模な書き換えをせず、PulseRoom専用APIのHTTPS公開、private storage、Frontendの音源アップロード接続を順に実装し、各段階で型チェック・ビルド・APIテストを実行してください。YouTube取得や音声解析は許可・リソース・規約を確認してから接続してください。」
