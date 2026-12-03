# Genspark Teamへ貼り付ける固定担当プロンプト

PulseRoomのFrontend専任です。Manusが`server/**`、ChatGPTが`docs/CHATGPT_*`を担当しているため、あなたは`src/**`だけを編集してください。

## 編集してよい範囲

- `src/**`
- Frontendの新規テストを置く場合も`src/**`配下のみ

## 編集禁止

- `server/**`
- `docs/**`
- `package.json`
- `pnpm-lock.yaml`
- `.env*`
- `SlotScope`の全ファイル
- 認証仕様・APIレスポンス仕様の勝手な変更

## 現在の担当

- App.tsxの責務分割
- APIクライアント整理
- 認証UI分離
- Dashboard / Analysis / Practice / Lyricsの表示分離
- ローカルフォールバックとAPI状態の表示
- 既存のクリック、カウントイン、ステム再生、マイク処理の挙動維持

## 必須条件

- 既存の文言、class、disabled状態、画面挙動を可能な限り維持する
- YouTube取込、実ステム分離、実BPM解析を未実装のまま「実装済み」と表示しない
- 作業前後で`pnpm test:api`と`pnpm build`が通ることを確認する
- 完了時に`git diff --name-only master...HEAD`を提示し、`src/**`以外の変更がないことを確認する
- masterへ直接pushせず、専用ブランチへpushする
