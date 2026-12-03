# Genspark Team向け PulseRoom引き継ぎ

## 目的

PulseRoomは、本人と仲間内数人がバンド練習に使う音楽練習ワークベンチです。曲ごとに音源、YouTube URL、歌詞、資料、ステム、BPM、拍グリッド、クリック、セクション、コードを扱います。

SlotScopeとは完全に別アプリです。SlotScopeのコード、設定、公開URL、データには触れないでください。

## 現在の状態

FrontendはVite + React 19 + TypeScriptで、メインUIは `src/App.tsx`、型は `src/domain/music.ts`、リズムのデモ解析は `src/lib/rhythm.ts`、スタイルは `src/styles.css`です。

BackendはNode.js標準ライブラリで、すでに本番向けのハードニングとサーバー分割が済んでいます。`server/index.mjs`は起動・組み立てだけを担当し、config/http/auth/store/routes/storage/workerへ分割済みです。APIテスト・workerテスト・単体テストの合計32件が成功しています。

最新の重要コミット:

- `9682860` API hardening, signed URLs, delete, quotas
- `471d2b4` ffprobe metadata worker, retry, recovery
- `c733904` server refactor into role-specific modules
- `34c5126` reproducible pnpm esbuild build approval

## 守る設計思想

- ユーザー提供歌詞を正本とし、自動認識は候補にする。
- BPMは整数に丸めず小数で保持する。
- 拍推定はスネアだけでなく、全体ミックスと確認済みステムの複数特徴量を統合する。
- ドラムがない区間も拍グリッドを補間してクリックを継続する。
- 10秒ごとに中央値、p95、最大偏差、ドリフト、欠落を検証する。
- ユーザーが曲に含まれる楽器を確定し、確認済みパートだけをステム対象にする。
- 練習画面では歌詞とコードを最優先し、設定は隠す。
- 実装できていない解析を「解析済み」と表示しない。
- 重い音声処理はHTTPリクエスト内で行わず、非同期job/workerにする。

## Genspark Teamに任せる範囲

最初の担当はFrontendの安全な分割だけです。Backendの `server/` は変更禁止です。YouTube取得、実ステム分離、BPMアルゴリズム、認証方式の変更、公開インフラ変更も今回の担当外です。

分割対象は次の候補です。

```text
src/api/client.ts             API URL、Bearer、fetch共通処理
src/hooks/usePulseRoomSync.ts localStorage/API同期、ログイン状態
src/components/TopBar.tsx
src/components/DashboardView.tsx
src/components/AnalysisView.tsx
src/components/PracticeView.tsx
src/components/LyricsView.tsx
src/components/AuthPanel.tsx
```

ただし、動作を変えないため、まず小さな単位で行ってください。状態やrefを過度に分散させず、音声再生の同期、クリック、カウントイン、マイク、タッチスワイプを壊さないことを優先します。

## 完了条件

- `src/App.tsx`の責務が減る。
- 画面の見た目・操作・localStorage fallback・API同期が変わらない。
- 認証トークン、API URL、API statusの表示が変わらない。
- 音源、ステム、クリック、カウントイン、セクションループの挙動が変わらない。
- `pnpm test:api` が32件すべて成功する。
- `pnpm build` が成功する。
- `node --check server/index.mjs` と分割後server全体の構文チェックが成功する。
- 変更ファイル一覧と、挙動を変えていない根拠をPRまたはコミットメッセージに残す。

## 実行コマンド

```bash
pnpm install --no-frozen-lockfile
pnpm test:api
pnpm build
find server -type f -name '*.mjs' -print0 | xargs -0 -n1 node --check
```

## 次の担当へ渡す未実装

Frontend分割後に、PulseRoom APIのHTTPS公開、Frontend音源アップロード接続、署名URL再生、FFmpegメタデータ表示、実BPM/拍解析、ステム分離worker、YouTube取り込み、正式メール/OAuthを順番に行います。
