# ファイル対応表（自動生成）

> 手で編集しないでください。`node scripts/file-map.mjs` で作り直します（古いままだとテストが失敗します）。
> 役割の文は、各ファイル1行目の `// [役割] …` から取っています。全体の流れは [ARCHITECTURE.md](ARCHITECTURE.md) を見てください。

- **使う**：このファイルが import しているファイル
- **使われる**：このファイルを import しているファイル
- **外部**：Node 標準・npm パッケージ（`node:child_process` があるファイルは ffmpeg / yt-dlp を起動します）

## サーバー：入口と設定

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `auth.mjs` | ログイン判定・セッショントークン・署名付きファイルURL・ログイン試行回数の制限 | `http.mjs` | `index.mjs` | `node:crypto` |
| `config.mjs` | 環境変数を読んで設定にまとめる。本番で足りない設定があれば起動を止める | — | `index.mjs` `routes/assets.mjs` `routes/files.mjs` `routes/songs.mjs` | `node:path` |
| `http.mjs` | HTTPの共通処理（ヘッダー・JSON送信・本文の読み取り）。業務ロジックは持たない | — | `auth.mjs` `index.mjs` `routes/assets.mjs` `routes/auth.mjs` `routes/files.mjs` `routes/jobs.mjs` `routes/songs.mjs` | — |
| `index.mjs` | サーバーの入口。設定・保存先・認証・ワーカー・各ルートを組み立てて起動するだけ（処理は持たない） | `auth.mjs` `config.mjs` `http.mjs` `routes/assets.mjs` `routes/auth.mjs` `routes/files.mjs` `routes/jobs.mjs` `routes/songs.mjs` `routes/static.mjs` `storage.mjs` `store.mjs` `worker.mjs` | — | `node:http` `node:path` |

## サーバー：API（URLごとの窓口）

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `routes/assets.mjs` | API: /api/songs/<id>/assets（アップロード・削除・署名URLの発行）。songs.mjs から呼ばれる | `analysis-inputs.mjs` `config.mjs` `http.mjs` `song-lock.mjs` `store.mjs` | `index.mjs` | `node:crypto` |
| `routes/auth.mjs` | API: /api/health ・ /api/auth/status ・ /api/auth/login ・ /api/auth/refresh | `http.mjs` | `index.mjs` | — |
| `routes/files.mjs` | API: /api/files/<署名トークン>（署名付きURLでの音源・画像の配信。ログイン不要、トークンが鍵） | `config.mjs` `http.mjs` `store.mjs` | `index.mjs` | — |
| `routes/jobs.mjs` | API: /api/jobs/<id>（解析ジョブの状態）と /api/jobs/<id>/retry（再試行） | `analysis-inputs.mjs` `http.mjs` | `index.mjs` | — |
| `routes/songs.mjs` | API: /api/songs と /api/songs/<id>（曲の作成・取得・更新・削除、/youtube 取込、/analysis 開始、/lyrics/align） | `analysis-inputs.mjs` `config.mjs` `contracts.mjs` `http.mjs` `lyrics-align.mjs` `song-lock.mjs` `store.mjs` `youtube.mjs` | `index.mjs` | `node:crypto` `node:fs` `node:os` |
| `routes/static.mjs` | 画面（vite build の dist/）の配信。/api 以外のパスはすべてここ（ページのパスは index.html） | — | `index.mjs` | `node:fs` `node:fs/promises` `node:path` |

## サーバー：保存（曲・ジョブ・音源ファイル）

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `mysql-store.mjs` | 曲とジョブを MySQL に保存・読み込みする（store.mjs から使う） | — | `store.mjs` | `mysql2/promise` |
| `song-lock.mjs` | 1曲ごとの排他ロック（同時アップロード・YouTube取込・削除の衝突を防ぐ） | — | `routes/assets.mjs` `routes/songs.mjs` | — |
| `storage.mjs` | 音源ファイルの保存先を選ぶ（MANUS_API_URL/KEY あり → Manus Private Storage、なし → ローカルディスク） | — | `index.mjs` | `node:crypto` `node:fs` `node:fs/promises` `node:path` `node:stream` `node:stream/promises` |
| `store.mjs` | 曲とジョブの保存先を選ぶ（DATABASE_URL あり → MySQL、なし → JSONファイル） | `mysql-store.mjs` | `index.mjs` `routes/assets.mjs` `routes/files.mjs` `routes/songs.mjs` `worker.mjs` | `node:fs/promises` `node:path` |

## サーバー：解析ジョブ

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `analysis-inputs.mjs` | 解析に使う音源（メイン＋確認済みステム）の選び方と、入力が変わったかの判定 | — | `routes/assets.mjs` `routes/jobs.mjs` `routes/songs.mjs` `worker.mjs` | — |
| `analysis-worker-entry.mjs` | Web Worker から analyzeAudioPcm を呼ぶ窓口（メッセージの受け取り・進み具合と結果の返送・取り消し・異常の通知） | `analyze-pcm.mjs` | — | — |
| `analyze-pcm.mjs` | デコード済みの音（PCM）から、リズム・拍子・テンポの解析結果を作る入口（Node でもブラウザの Web Worker でも同じ結果） | `meter-analysis.mjs` `pcm-bands.mjs` `rhythm-analysis.mjs` | `scripts/eval-synth.mjs` `analysis-worker-entry.mjs` | — |
| `audio-envelope.mjs` | ffmpeg で音源をデコードし、10msごとのエネルギー列と0.5msごとの細かいエネルギー列を作る | — | `worker.mjs` | `node:child_process` |
| `auto-stems.mjs` | 自動ステム分離のつなぎ役：分離 → 解析用の音源に変える → 練習用にAACで保存。worker.mjs から runAutoStems を1回呼ぶだけ | `stem-separation.mjs` | `worker.mjs` | `node:child_process` `node:crypto` `node:fs` `node:path` |
| `beat-features.mjs` | 各パルス（8分音符など）が「小節の頭らしいか」を音から数値にする（低音の立ち上がり・和音の変化・全体の立ち上がり） | `chord-estimation.mjs` `stats.mjs` | `meter-analysis.mjs` | — |
| `beat-timing.mjs` | サブms精度の拍合わせ（オンセット補正・ロバスト回帰・ノリの分離・厳格判定・テンポ変化の当てはめ） | `stats.mjs` | `meter-analysis.mjs` `rhythm-analysis.mjs` | — |
| `chord-candidates.mjs` | 解析ジョブ用：メイン音源をデコードしてコード候補（未確定）を作る | `chord-estimation.mjs` | `worker.mjs` | `node:child_process` |
| `chord-estimation.mjs` | 音からコードを推定する計算（クロマ → 24種のテンプレート → Viterbi で平滑化） | — | `beat-features.mjs` `chord-candidates.mjs` `tools/chord-eval.mjs` | — |
| `contracts.mjs` | つなぎ目の約束（データの形）を確かめる関数。サーバーが保存する song.rhythm・拍子表・テンポ表・自動ステムの形をここで1か所に決める | — | `routes/songs.mjs` `worker.mjs` | — |
| `meter-analysis.mjs` | 拍子タイムテーブルとテンポタイムテーブルを作る（8分音符の拍の列 → 小節の頭らしさ → 拍子の推定） | `beat-features.mjs` `beat-timing.mjs` `meter-map.mjs` `pulse-tracker.mjs` `stats.mjs` | `analyze-pcm.mjs` `worker.mjs` | — |
| `meter-map.mjs` | パルス列とアクセントから小節の区切りと拍子の時間表を推定する | — | `meter-analysis.mjs` | — |
| `pcm-bands.mjs` | デコード済みのPCMから、帯域フィルタと10ms/0.5msのエネルギー列を作る（ffmpegなし。ブラウザでもNodeでも同じ結果） | — | `analyze-pcm.mjs` | — |
| `pulse-tracker.mjs` | テンポが徐々に変わっても拍（パルス）を追いかけて、1つずつの時刻とBPMを出す | — | `meter-analysis.mjs` | — |
| `rhythm-analysis.mjs` | リズム解析の本体（オンセット検出 → テンポ候補 → 拍グリッド → 10秒検証 → テンポ追従の拍） | `beat-timing.mjs` `stats.mjs` `tempo-map.mjs` `tempo-octave.mjs` `variable-beat-grid.mjs` | `analyze-pcm.mjs` `worker.mjs` | — |
| `stats.mjs` | 中央値・パーセンタイルなど、解析で共通に使う統計の小道具 | — | `beat-features.mjs` `beat-timing.mjs` `meter-analysis.mjs` `rhythm-analysis.mjs` | — |
| `stem-separation.mjs` | 自動ステム分離（Demucs）を子プロセスで実行し、パートごとのWAVの場所を返す。PULSEROOM_STEM_SEPARATION=demucs のときだけ使う | — | `auto-stems.mjs` `worker.mjs` | `node:child_process` `node:fs/promises` `node:os` `node:path` |
| `tempo-map.mjs` | テンポが変わる大まかな区間を見つける（細かい位置は beat-timing.mjs が決め直す） | — | `rhythm-analysis.mjs` | — |
| `tempo-octave.mjs` | 局所テンポの倍・半分の取り違えを直し、本当のテンポ変化だけを区間として残す | — | `rhythm-analysis.mjs` | — |
| `variable-beat-grid.mjs` | 区間ごとのテンポから拍を並べる（beat-timing.mjs の当てはめが失敗したときの予備） | — | `rhythm-analysis.mjs` | — |
| `worker.mjs` | 解析ジョブを1件ずつ処理する（メタデータ → リズム解析 → コード候補）。HTTPの中では重い処理をしない | `analysis-inputs.mjs` `audio-envelope.mjs` `auto-stems.mjs` `chord-candidates.mjs` `contracts.mjs` `meter-analysis.mjs` `rhythm-analysis.mjs` `stem-separation.mjs` `store.mjs` | `index.mjs` | `node:child_process` |

## サーバー：取り込み

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `lyrics-align.mjs` | 音声の文字起こしから歌詞の各行のタイミング候補を作る（歌詞の文字は変えない） | — | `routes/songs.mjs` | `node:fs/promises` `node:path` |
| `youtube.mjs` | YouTube の単一動画URLの検証と、yt-dlp による音声の取り込み | — | `routes/songs.mjs` | `node:child_process` `node:fs/promises` `node:path` |

## サーバー：開発用ツール

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `scripts/eval-synth.mjs` | 合成曲の一式を解析にかけ、拍子の余計な変更・BPM・小節の頭の合い方を一覧にする（精度を見直すときの物差し） | `scripts/synth-song.mjs` `analyze-pcm.mjs` | — | — |
| `scripts/file-map.mjs` | docs/FILE_MAP.md（ファイル対応表）を作る。各ファイル1行目の「// [役割]」と import 文から自動生成する | — | — | `node:fs` `node:path` `node:url` |
| `scripts/synth-song.mjs` | 解析の確認用に、本物の曲に近い合成曲（ドラム・ベース・コード・歌のような音・演奏のゆらぎ）を作る（開発用の道具。音源は保存しない） | — | `scripts/eval-synth.mjs` | — |
| `tools/chord-eval.mjs` | 開発用コマンド：コード推定の正解率を測る（node server/tools/chord-eval.mjs 音源 正解.json） | `chord-estimation.mjs` | — | `node:child_process` `node:fs` `node:path` `node:url` |
| `tools/synth-song.mjs` | 開発用：拍子とテンポの正解が分かっている合成曲（音声＋正解の時間表）を作る | — | — | `node:fs` `node:path` `node:url` |

## 画面：入口と型

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `App.tsx` | 画面全体の組み立て。曲データの状態を持ち、各フック（hooks/）と各画面（components/）をつなぐ | `components/AnalysisView.tsx` `components/AuthGate.tsx` `components/DashboardView.tsx` `components/LyricsView.tsx` `components/PracticeView.tsx` `components/TopBar.tsx` `domain/app-state.ts` `domain/music.ts` `domain/project-storage.ts` `hooks/useApiSync.ts` `hooks/useAuth.ts` `hooks/useMicrophoneMonitor.ts` `hooks/usePlayback.ts` `hooks/usePracticeShortcuts.ts` `hooks/useUploadQueue.ts` `lib/api.ts` `lib/chord-candidates.ts` `lib/lyrics.ts` `lib/practice-cursor.ts` `lib/rhythm.ts` `lib/timeline.ts` `lib/viewport.ts` | `main.tsx` | `react` |
| `domain/app-state.ts` | 画面の状態の型（表示中のタブ・API接続状態など） | — | `App.tsx` `components/DashboardView.tsx` `components/TopBar.tsx` `hooks/useApiSync.ts` `hooks/useUploadQueue.ts` | — |
| `domain/music.ts` | 曲データの型（曲・音源・リズム・歌詞・コード）。サーバーとやり取りする形もここで決まる | — | `App.tsx` `components/AnalysisView.tsx` `components/DashboardView.tsx` `components/LyricsView.tsx` `components/PracticeView.tsx` `components/TopBar.tsx` `domain/project-storage.ts` `hooks/useApiSync.ts` `hooks/usePlayback.ts` `hooks/useUploadQueue.ts` `lib/api.ts` `lib/chord-candidates.ts` `lib/lyrics.ts` `lib/rhythm.ts` `lib/song-sync.ts` `lib/timeline.ts` | — |
| `domain/project-storage.ts` | 曲データをブラウザに保存・復元する（壊れたデータは安全な初期値に戻す） | `domain/music.ts` | `App.tsx` | — |
| `main.tsx` | 画面の入口。App を表示するだけ | `App.tsx` `styles.css` | — | `react` `react-dom/client` |
| `vite-env.d.ts` | Vite の型定義（import.meta.env など） | — | — | — |

## 画面：各画面（components）

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `components/AnalysisView.tsx` | 画面: 解析と10秒検証（ズレ・ノリの表示、BPM・オフセット・拍子の手動補正） | `components/TimelineEditor.tsx` `domain/music.ts` `lib/lyrics.ts` `lib/rhythm.ts` `lib/timeline.ts` | `App.tsx` | `react` |
| `components/AuthGate.tsx` | 画面: ログイン（メールアドレス＋ログインコード） | — | `App.tsx` | — |
| `components/DashboardView.tsx` | 画面: 曲ワークスペース（音源・資料のアップロード、YouTube取込、プレビュー） | `domain/app-state.ts` `domain/music.ts` `lib/lyrics.ts` `lib/rhythm.ts` | `App.tsx` | `react` |
| `components/LyricsView.tsx` | 画面: 歌詞・セクション・コード（タイミング編集、自動推定、コード候補の採用） | `domain/music.ts` `lib/chord-candidates.ts` `lib/lyrics.ts` `lib/rhythm.ts` | `App.tsx` | `react` |
| `components/PracticeView.tsx` | 画面: 練習プレイヤー（歌詞・コード表示、クリック、テンポ追従、ループ、ステム音量） | `domain/music.ts` `lib/lyrics.ts` `lib/rhythm.ts` `lib/viewport.ts` | `App.tsx` | `react` |
| `components/TimelineEditor.tsx` | 画面: 拍子・テンポのタイムテーブルを手で直す（区切りの追加・削除、拍子とBPMの変更） | `components/TimelineTables.tsx` `lib/bar-edit.ts` `lib/meter-lock.ts` `lib/meter-merge.ts` `lib/meter-suspects.ts` `lib/meters.ts` `lib/tempo-lock.ts` | `components/AnalysisView.tsx` | `react` |
| `components/TimelineTables.tsx` | 画面: 拍子タイムテーブルとテンポタイムテーブル（ms の小数点以下まで） | — | `components/TimelineEditor.tsx` | — |
| `components/TopBar.tsx` | 画面: 上部バー（BPM・保存状態・ログアウト・タブ切り替え） | `domain/app-state.ts` `domain/music.ts` `lib/lyrics.ts` `lib/rhythm.ts` | `App.tsx` | — |

## 画面：状態と処理（hooks）

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `hooks/useApiSync.ts` | サーバーとの同期（曲の作成・更新の送信、再読み込み時の復元） | `domain/app-state.ts` `domain/music.ts` `lib/api.ts` `lib/song-sync.ts` | `App.tsx` | `react` |
| `hooks/useAuth.ts` | ログイン状態の管理と、ログイン期限の自動延長（/api/auth/refresh） | `lib/api.ts` | `App.tsx` | `react` |
| `hooks/useMicrophoneMonitor.ts` | マイクの入力レベル表示 | `lib/audio-context.ts` | `App.tsx` | `react` |
| `hooks/usePlayback.ts` | 再生・カウントイン（プリロール）・クリック。クリックは AudioContext の時計で先読み予約する | `domain/music.ts` `lib/audio-context.ts` `lib/click-scheduler.ts` `lib/stem-sync.ts` | `App.tsx` | `react` |
| `hooks/usePracticeShortcuts.ts` | 練習プレイヤーのキーボードショートカット（Space・←→・L・C・S・Esc） | — | `App.tsx` | `react` |
| `hooks/useUploadQueue.ts` | アップロードの順番待ち（曲がサーバーにできてから送る） | `domain/app-state.ts` `domain/music.ts` `lib/api.ts` | `App.tsx` | `react` |

## 画面：計算とサーバー窓口（lib）

| ファイル | 役割 | 使う | 使われる | 外部 |
|---|---|---|---|---|
| `lib/api.ts` | サーバーAPIの呼び出し。画面からサーバーへの窓口はこのファイルだけ（署名付きファイルURLの取得を除く） | `domain/music.ts` | `App.tsx` `hooks/useApiSync.ts` `hooks/useAuth.ts` `hooks/useUploadQueue.ts` `lib/song-sync.ts` | — |
| `lib/audio-context.ts` | アプリ全体で1つの AudioContext を共有する | — | `hooks/useMicrophoneMonitor.ts` `hooks/usePlayback.ts` | — |
| `lib/bar-edit.ts` | 小節を1つずつ確認・直すための部品（小節の一覧を作る、分ける・つなぐ・3/4⇄6/8の読み替え、そして拍子の行に戻す）。拍の時刻は変えず、小節のまとめ方だけを変える | `lib/meters.ts` `lib/timeline-grid.ts` | `components/TimelineEditor.tsx` | — |
| `lib/chord-candidates.ts` | 推定されたコード候補を、自分のコード一覧に採用する | `domain/music.ts` | `App.tsx` `components/LyricsView.tsx` | — |
| `lib/click-scheduler.ts` | クリック予約の計算（先読み範囲・時計の補間・再生位置の平滑化・カウントインの計画） | — | `hooks/usePlayback.ts` | — |
| `lib/lyrics.ts` | 歌詞の取り込み・セクションの作成・各種ラベル（日本語表示名） | `domain/music.ts` `lib/rhythm.ts` | `App.tsx` `components/AnalysisView.tsx` `components/DashboardView.tsx` `components/LyricsView.tsx` `components/PracticeView.tsx` `components/TopBar.tsx` | — |
| `lib/meter-lock.ts` | 拍子の行を「曲全体で1つの拍子」にまとめる（誤検出の拍子変更をまとめて消す一括の手直し。テンポの行は触らない） | `lib/timeline-grid.ts` | `components/TimelineEditor.tsx` | — |
| `lib/meter-merge.ts` | 手動タイムテーブルで、連続する7/8の行を2小節ずつ7/4にまとめる（行の分割位置と、まとめられない理由を計算する） | `lib/timeline-grid.ts` `lib/timeline.ts` | `components/TimelineEditor.tsx` | — |
| `lib/meter-suspects.ts` | 拍子タイムテーブルで「自動推定が怪しいかもしれない行」に印をつける（見直す場所の目安。正誤の判定ではない） | `lib/timeline.ts` | `components/TimelineEditor.tsx` | — |
| `lib/meters.ts` | 選べる拍子の一覧（画面側）。サーバーの server/contracts.mjs の ALLOWED_METERS と同じ内容（一致はテストで保証） | — | `components/TimelineEditor.tsx` `lib/bar-edit.ts` | — |
| `lib/practice-cursor.ts` | 今の時刻で鳴っている歌詞・コードと、次の歌詞・コードを求める | — | `App.tsx` | — |
| `lib/rhythm.ts` | リズム結果の変換（サーバー形式 → 画面形式）、手動補正の適用、拍グリッドの作成 | `domain/music.ts` `lib/timing-windows.ts` | `App.tsx` `components/AnalysisView.tsx` `components/DashboardView.tsx` `components/LyricsView.tsx` `components/PracticeView.tsx` `components/TopBar.tsx` `lib/lyrics.ts` `lib/song-sync.ts` | — |
| `lib/song-sync.ts` | サーバーから来た曲・ジョブの内容を、画面の曲データに反映する（純粋関数） | `domain/music.ts` `lib/api.ts` `lib/rhythm.ts` | `hooks/useApiSync.ts` | — |
| `lib/stem-sync.ts` | ステム音源を本体の再生位置に合わせ続けるための補正量を決める（純粋関数） | — | `hooks/usePlayback.ts` | — |
| `lib/tempo-lock.ts` | テンポの行を「曲全体で一定のBPM」にまとめる（キメや揺れに引っ張られた細かいテンポ変化を、まとめて消す手直し。拍子の行は触らない） | `lib/timeline-grid.ts` | `components/TimelineEditor.tsx` | — |
| `lib/timeline-grid.ts` | 拍子・テンポのタイムテーブルから、クリックを鳴らす拍の列を作る | — | `lib/bar-edit.ts` `lib/meter-lock.ts` `lib/meter-merge.ts` `lib/tempo-lock.ts` `lib/timeline.ts` | — |
| `lib/timeline.ts` | 自動推定の拍子・テンポ表と、手で直した表のどちらを使うかを決め、クリック用の拍（BeatMarker）に変える | `domain/music.ts` `lib/timeline-grid.ts` | `App.tsx` `components/AnalysisView.tsx` `lib/meter-merge.ts` `lib/meter-suspects.ts` | — |
| `lib/timing-windows.ts` | 10秒窓の厳格判定（server/beat-timing.mjs と同じ処理。一致はテストで保証） | — | `lib/rhythm.ts` | — |
| `lib/viewport.ts` | 縦表示・横表示の判定と切り替え | — | `App.tsx` `components/PracticeView.tsx` | `react` |
