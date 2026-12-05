# Muse への移植計画（自分だけが使う前提）

更新: 2026-12-05。PulseRoom の画面と解析を、Muse の Web Artifact（TypeScript space）の中で、持ち主ひとりだけが使う形に移す。Muse 側の現行アプリ（歌詞表示アプリ）の構成は、渡されたソース一式で確認した。

## 1. 先に分かったこと

| 項目 | PulseRoom（今） | Muse（移植先） |
|---|---|---|
| サーバー | Node（ffmpeg・yt-dlp・Demucs が使える） | Bun のアクション（`defineAction`）。ffmpeg 等を呼ぶ手段は見当たらない |
| DB | JSON ファイル／MySQL | SQLite（Drizzle）＋ Blob |
| 画面 | Vite + React 19 | `bun build` の React 19 クライアント |
| 解析 | サーバーのワーカー | **ブラウザ側で動かす**（下記） |

**解析の中身（リズム・拍子・テンポの判定）は、純粋な JavaScript** です。Node 固有なのは、ffmpeg で音を読み込む部分だけでした。そこを `server/pcm-bands.mjs` に置き換えて、**ffmpeg なしで同じ結果**になることを確認済みです。

- 3曲で、ffmpeg を使う方法と使わない方法を比べました。
  - 24時：拍子の区切りが全部一致、小節頭の差は最大 0.03ms。
  - 美しい鰭：区切りの数は一致、小節頭の差は最大 0.1ms。
  - 青い春：区切りの数は一致、小節頭の差は最大 0.8ms（ほぼすべて 1ms 以内の丸め違い）。
- 読み込みが1回で済むので、解析前の処理は約4倍速くなります（約 2.5 秒 → 約 0.6 秒）。

## 2. 移植後の構成

1. **ブラウザ**：音声ファイルを `AudioContext`（48kHz・モノラル）で読み込み、PCM を Web Worker に渡す。
2. **Worker**：`analysisSourcesFromPcm` → `analyzeRhythmSources` → `resamplePcm`（11025Hz）→ `analyzeMeterAndTempo`。進み具合を画面に返す。
3. **アクション**：解析結果（`rhythm`・`meterMap`・`tempoTimeline`）を SQLite に保存。音声は Blob。
4. **画面**：PulseRoom の React 画面をそのまま持ち込み、`src/lib` の API 呼び出しだけを Muse のアクションに差し替える。タイムテーブル編集・クリック・練習再生は同じコード。

## 3. 持ち込まないもの（理由）

- **YouTube 取り込み**：yt-dlp が動かせない。音声ファイルをアップロードする形にする。
- **自動ステム分離（Demucs）**：同上。ステムは Muse の既存アプリと同じく、手元で作ってアップロードする。再生側（ドリフト補正など）は持ち込む。
- **ジョブキュー・ログイン・クォータ**：ひとり用なので不要。

## 4. 進める順番

1. ✅ 解析の部品を ffmpeg なしにする（`server/pcm-bands.mjs`、テスト 5 件、3曲で一致を確認）。
2. ✅ Worker 用の入口（PCM → 解析結果）：`server/analyze-pcm.mjs`（`analyzeAudioPcm`）と、メッセージ窓口 `server/analysis-worker-entry.mjs`。48kHz 以外は拒否、進み具合・取り消し（段の間）・異常の通知つき。3曲で、ffmpeg 経路と拍子の区切りが全部一致（24時 15 区間、青い春 23、美しい鰭 9）。解析時間は3曲を同時に動かして約 14〜16 秒、メモリは約 350MB（スマホでの実測は手順5）。
3. Muse 側のスキーマ（曲の行に解析結果と手動タイムテーブルを足す）とアクション。
4. 画面の持ち込みと API の差し替え。
5. スマホでの動作確認（4分の曲で、メモリと時間を測る）。

## 5. 私にできないこと

Muse のビルドと公開は、Muse 側のビルダー経由でしかできません。私は、移植用のソース一式と、ビルダーに渡す依頼文を作ります。Muse での実機確認は、あなたにお願いします。
