# PulseRoom 3エージェント並行作業ルール

このリポジトリでは、Manus・Genspark Team・ChatGPTを同時並行で使う。**同じファイルを複数の担当が編集してはいけない。**

## 固定担当範囲

### Manus
- ブランチ: `master`
- 編集可: `server/**`
- 原則編集可: `docs/DEPLOY.md`、`docs/THREE_AGENT_WORKPLAN.md`
- 担当: API、認証、ストレージ、worker、音声解析実装、解析ジョブ、サーバーテスト
- 編集禁止: `src/**`、ChatGPT担当の仕様書、SlotScope

### Genspark Team
- ブランチ: `genspark/frontend-split` または作業内容ごとの `genspark/*`
- 編集可: `src/**`
- 担当: React画面、hooks、APIクライアント、練習画面UI、Frontendテスト
- 編集禁止: `server/**`、`docs/**`、`package.json`、`pnpm-lock.yaml`、SlotScope
- masterへ直接pushしない。PRまたはブランチで提出する。

### ChatGPT
- ブランチ: `chatgpt/analysis-spec` または作業内容ごとの `chatgpt/*`
- 編集可: `docs/CHATGPT_*` および依頼ごとに明記された新規仕様書だけ
- 担当: 音声解析アルゴリズムの設計レビュー、BPM/拍/テンポマップ/歌詞同期の仕様、テストケース、リスク指摘
- 編集禁止: `server/**`、`src/**`、既存の他エージェント担当docs、`package.json`、`pnpm-lock.yaml`、SlotScope
- 実装コードを書かない。仕様書・レビューだけを提出する。

## 同期前の必須確認

1. 自分の担当外ファイルを変更していないことを確認する。
2. `git diff --name-only master...HEAD` または対象ブランチとの差分を確認する。
3. 秘密情報、`.env`実値、音源、`server/data/`を含めない。
4. 担当外の変更があれば、該当変更を削除してから提出する。
5. Manusが統合前にテスト・build・構文チェックを実行する。

## 現在の作業分割

- Manus: 実音源解析workerとサーバー側解析基盤
- Genspark: Frontend責務分割とUI/API接続整理
- ChatGPT: 実音源解析仕様、品質基準、テスト設計のレビュー

## 統合方針

Gensparkの`src/**`変更とChatGPTの`docs/CHATGPT_*`変更は、Manusが差分確認後にmasterへ統合する。`server/**`はManusが所有しているため、他担当のserver変更は採用しない。SlotScopeは常に別アプリであり、参照・変更・公開設定変更をしない。
