# Genspark Teamに貼り付ける作業プロンプト

このGitHubリポジトリはPulseRoomです。まず `CLAUDE.md`、`PULSEROOM_CLAUDE_HANDOFF.md`、`docs/GENTEAM_HANDOFF.md`、`README.md`を読んでください。

## 今回の依頼

今回はFrontendの責務分割だけを行ってください。目的は巨大な `src/App.tsx` を、動作を変えずに画面・API同期・認証UIへ分割することです。

最初に変更計画をファイル一覧で示し、その後に実装してください。Backendはすでにテスト済みなので、`server/`、`server/test/`、`docs/DEPLOY.md`、認証仕様、APIのレスポンス仕様は変更しないでください。

## 分割候補

- `src/api/client.ts`: `VITE_API_BASE_URL`、Bearerトークン、JSON fetch共通処理
- `src/hooks/usePulseRoomSync.ts`: localStorage fallback、API health、曲同期、auth-required状態
- `src/components/AuthPanel.tsx`: 現在のログイン画面
- `src/components/TopBar.tsx`: ブランド、API状態、ログアウト
- `src/components/DashboardView.tsx`: 曲登録、楽器編成、ステム登録、資料
- `src/components/AnalysisView.tsx`:解析状態、10秒窓
- `src/components/PracticeView.tsx`:再生、クリック、カウントイン、ステム同期、マイク、設定シート
- `src/components/LyricsView.tsx`:歌詞、セクション、タイムライン、コード手入力

これは候補です。既存のref、音声要素、AudioContext、タッチ操作、タイマーのライフサイクルを壊さない構成を優先してください。必要なら最初の作業では `src/api/client.ts` と `src/hooks/usePulseRoomSync.ts` だけに留めてください。

## 絶対条件

1. `/home/ubuntu/slotscope`やSlotScope関連設定には触れない。
2. `server/`は変更しない。
3. UI表示、文言、操作、localStorage fallback、API同期、認証状態を変更しない。
4. 実音源解析、YouTube取得、実ステム分離、リアルタイム拍追従を今回追加しない。
5. 実装できていない機能を解析済みとして表示しない。
6. 音源再生、ステム同期、クリック、4/8拍カウントイン、セクションループ、縦横切替、マイクレベル表示を壊さない。
7. テストとビルドを実行し、結果を報告する。

## 完了条件

```bash
pnpm test:api
pnpm build
find server -type f -name '*.mjs' -print0 | xargs -0 -n1 node --check
```

32件のAPI/worker/unit testが全て成功し、Viteビルドも成功する必要があります。変更前後で画面の挙動が変わっていないことを説明してください。大規模変更になりそうなら、一度停止して変更計画だけを提示してください。

## 重要な設計思想

ユーザーの歌詞を正本にする。BPMは小数を保持する。拍推定はドラムのスネアだけに依存せず、全体ミックスと複数楽器の特徴を統合する。ドラムがない区間も前後の拍グリッドを継続する。10秒窓で偏差を検証する。確認済み楽器だけをステム対象にする。練習中は歌詞とコードを最優先で見せる。
