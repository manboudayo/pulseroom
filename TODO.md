# TODO

## Backend / access

- [x] PulseRoom専用のWebDevプロジェクトを作成・接続する（owner限定。非OneDrive作業コピーでManaged Git checkpoint保存済み）
- [ ] SlotScopeのプロジェクト、公開URL、ソースを変更しない
- [x] Frontend/APIを同一Origin hybrid routingへ整理し、Vite開発proxyとAPI container契約を追加する
- [ ] Manus OAuthまたはメール送信ログインを本番接続する
- [ ] private storageを本番のオブジェクトストレージ（またはWebDev private storage）へ置き換える（`server/storage.mjs` のインターフェースを差し替える）
- [x] 署名付き再生URL・削除・容量制限・CORS限定・ログインレート制限・本番起動ガードをAPIへ追加する
- [ ] APIをHTTPSで実際に公開し、`VITE_API_BASE_URL` から到達できることを確認する（デプロイ作業）
- [x] 許可メール・署名セッション付きAPI土台を追加する
- [x] フロントエンドから曲メタデータ・歌詞・コード・楽器編成をAPIへ自動同期する
- [x] API認証トークン入力・ログインUIをフロントエンドへ追加する

## Analysis jobs

- [x] 解析ジョブのキュー、進捗、失敗理由、再試行を実装する（ffprobeメタデータ段階まで。`server/worker.mjs`）
- [ ] サーバー側の音声特徴量抽出を実装する
- [ ] 全体ミックス・ドラム・ベース・ギター・ピアノ・シンセ・ボーカルの合意を実装する
- [ ] 10秒窓検証を実音源解析へ接続する
- [ ] 手動補正値と解析原値を分離保存する

## Import / stem

- [ ] Frontendの音源・ステム選択をアップロードAPIへ自動接続し、再生は署名URLを使う

- [x] WAV/MP3アップロードAPIのprivate storage土台を追加する（本番公開・署名URLは未接続）
- [ ] YouTube URL入力からの音源化を許可されたバックエンド経路に接続する（yt-dlp取得・単一動画URL検証・private storage保存・解析入力接続を実装済み。公開コンテナでの実取得、永続ストレージ移行、運用監視は未完了）
- [ ] 非同期ステム分離ワーカーを接続する
- [ ] ステムの再生・ミュート・音量・同期を実装する

## Lyrics / materials

- [ ] ユーザー歌詞を正本としてDBへ保存する
- [ ] 文字起こしは候補生成専用として接続する
- [ ] PNG、画像、テキスト、解析JSONを曲ごとの資料として保存・表示する
- [x] コードイベントの手入力・開始終了秒編集UIを追加する
- [ ] 自動コード推定を解析ジョブへ接続する

## Practice UX additions completed in the prototype

- [x] 再生前カウントインなし / 4拍 / 8拍
- [x] デモ拍子の3/4、4/4、6/8切替
- [x] ローカル音源のメタデータ長を取得してプレイヤーへ反映
- [x] ローカル音源再生前のカウントイン
- [x] パート別ステム音源のローカル登録
- [x] メイン音源とステムのブラウザ同期再生
- [x] 曲ごとの楽器編成確認と確認結果のlocalStorage保存
- [x] 確認済み編成をバックエンドDBへ保存
- [x] TXT/MD歌詞資料の読み込みと候補タイムライン生成
- [x] 練習画面から設定を隠し、スワイプで開くUI
