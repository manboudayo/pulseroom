# TODO

## Backend / access

- [x] PulseRoom専用のWebDevプロジェクトを作成・接続する（owner限定。非OneDrive作業コピーでManaged Git checkpoint保存済み）
- [x] SlotScopeのプロジェクト、公開URL、ソースを変更しない（厳守継続）
- [x] Frontend/APIを同一Origin hybrid routingへ整理し、Vite開発proxyとAPI container契約を追加する
- [x] 許可メール・英数字ログインコード・署名セッション付きAPIとログインUIを実装する
- [x] 署名付き再生URL・削除・容量制限・CORS限定・ログインレート制限・本番起動ガードをAPIへ追加する
- [x] 曲単位排他ロック（`server/song-lock.mjs`）とatomic書き込み（`server/storage.mjs`）を追加する
- [x] フロントエンドから曲メタデータ・歌詞・コード・楽器編成・手動補正をAPIへ自動同期する
- [x] ページ再読み込み後にサーバー保存済みの音源・ステム・資料の署名URLを自動復元する
- [ ] Manus OAuthまたはメール送信ログインを本番接続する
- [x] Managed Database（MySQL / `DATABASE_URL`）永続ストアを実装する（`server/mysql-store.mjs`、340秒アイドル切断対策・冪等マイグレーション・ローカルJSONフォールバック）
- [x] Manus Private Object Storage（`private/*` presign PUT/GET・オンデマンドmaterialize・`Cache-Control: no-store` 302署名配信）を実装する（`server/storage.mjs`, `server/routes/files.mjs`, `server/worker.mjs`）
- [x] ユーザー歌詞・曲メタデータ・手動補正をManaged DBへ永続保存する

## Analysis jobs

- [x] 解析ジョブのキュー、進捗、失敗理由、再試行（`POST /api/jobs/:id/retry` とフロントRetryボタン）を実装する
- [x] 音源未保存時の解析開始を `409 no_audio_asset` で即座に案内する
- [x] サーバー側の10ms高分解能オンセットフラックス抽出と複数ソース合意・放物線補間小数BPM推定・10秒窓実測を実装する（`server/rhythm-analysis.mjs`, `server/worker.mjs`）
- [x] 手動補正値（`manualRhythmOverrides`: BPM・拍位相オフセットms・拍子）と解析原値を分離保存し、非破壊適用・原値リセットUIを実装する
- [x] 曲中のテンポチェンジ追従（区間ごとの当てはめ・変化位置の推定・練習プレイヤーの「テンポ追従」）
- [x] サブms精度の拍合わせ・ノリ（前のり/後のり）の分離・10秒窓の厳格判定（95%≤2ms・最大≤5ms）
- [x] コード候補の自動推定（解析ジョブ → 歌詞・セクションタブで採用）
- [ ] 実曲での精度確認（公開後）。確定リズム判定は引き続き「要確認」で返す
- [x] 拍子の途中変更とテンポ変化のタイムテーブル（`server/meter-analysis.mjs`）。手で直せる
- [ ] 実曲で残る余計な拍子変化の整理（24時 2:06〜2:21、青い春の3/4・6/8）と、7/8の連続を7/4で表すかどうかの決定（PR #24）

## Import / stem

- [x] Frontendの音源・ステム選択をアップロードAPIへ自動接続し、再生は署名URLを使う
- [x] ステムの再生・個別ミュート・音量・`playbackRate` 同期を実装する
- [x] YouTube単一動画URL検証・yt-dlp音声取得・private storage保存・解析入力接続を実装する（`server/youtube.mjs`, `POST /api/songs/:id/youtube`）
- [ ] 公開コンテナでのYouTube実取得スモークテスト・レート監視・永続ストレージ移行を完了する
- [x] 自動ステム分離（Demucs）を解析ジョブに接続し、練習画面で再生する（`server/stem-separation.mjs`, `server/auto-stems.mjs`）。公開後の実機確認は未

## Lyrics / materials / responsive UX

- [x] スマホ・iPad・PC 3画面比率のレスポンシブ最適化（`useViewportLayout`, `100dvh`, `safe-area-inset`）
- [x] 練習プレイヤー＆歌詞画面の両方に縦画面・横画面モード（自動/縦/横切替）を実装する
- [x] 次行歌詞・次コード表示、常設ミニトランスポート、PCキーボードショートカットを実装する
- [x] PNG、画像、テキスト、解析JSONを曲ごとの資料として保存・サムネイル/モーダルプレビュー・削除する
- [x] 歌詞タイムテーブルの「現在再生時刻をセット（今）」打刻ボタンとコードイベント追加・削除を実装する
- [x] 音声文字起こし（`scribe_v2`）＋ユーザー正本歌詞への単調増加Forced Alignment候補生成（ボーカルstem優先・歌詞文字列不変・`POST /api/songs/:id/lyrics/align`）を実装する
- [ ] 自動コード推定モデルを解析ジョブへ接続する
- [ ] マイク入力からのリアルタイム拍追従アルゴリズムを実装する（現在は入力レベルメーター表示まで）

## Practice UX additions completed

- [x] 再生前カウントインなし / 4拍 / 8拍
- [x] 拍子の3/4、4/4、6/8切替
- [x] ローカル音源・サーバー音源のメタデータ長取得とプレイヤー反映
- [x] パート別ステム音源の登録・削除・同期再生・個別ミュート・テンポ連動
- [x] 曲ごとの楽器編成確認とサーバー保存
- [x] 練習画面から詳細設定をスワイプ／ボタンで開閉するシートUI
