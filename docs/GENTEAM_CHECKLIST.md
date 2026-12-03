# Genspark Team作業チェックリスト

## 変更前

- [ ] `CLAUDE.md`、`PULSEROOM_CLAUDE_HANDOFF.md`、`docs/GENTEAM_HANDOFF.md`を読んだ
- [ ] `server/`を変更対象から除外した
- [ ] `src/App.tsx`の現状と音声ref/timerの関係を確認した
- [ ] 変更計画を提示した

## 実装

- [ ] API共通処理を必要に応じて`src/api/client.ts`へ抽出
- [ ] API/localStorage同期を必要に応じてhookへ抽出
- [ ] UIを責務ごとのcomponentへ分割
- [ ] 既存の画面文言、CSS class、操作を維持
- [ ] 音声再生・ステム・クリック・マイクのrefを壊していない

## 検証

- [ ] `pnpm test:api` — 32 passed
- [ ] `pnpm build` — success
- [ ] server全体の`node --check` — success
- [ ] Previewで曲登録、ログイン、解析表示、歌詞編集、練習プレイヤーを確認
- [ ] GitHubの変更一覧と、変更しなかったserver一覧を報告
