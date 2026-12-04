# PulseRoom の構成とつなぎ目

この1枚で「どのファイルがどこにつながるか」が分かるようにしています。ファイルごとの細かい対応（誰が誰を import しているか）は自動生成の [FILE_MAP.md](FILE_MAP.md) にあります。

## 1. 全体：1つのコンテナで全部動く

```mermaid
flowchart LR
  B["ブラウザ"] -->|"/ と /practice など"| S["server/routes/static.mjs<br/>画面 dist/ を配信"]
  B -->|"/api/..."| I["server/index.mjs<br/>入口（組み立てだけ）"]
  I --> R["server/routes/*.mjs<br/>URLごとの窓口"]
  R --> ST["server/store.mjs<br/>曲・ジョブ"]
  R --> SG["server/storage.mjs<br/>音源ファイル"]
  R -->|"解析を頼む"| W["server/worker.mjs<br/>解析ジョブ"]
  W --> ST
  W --> SG
  ST -->|"DATABASE_URL"| DB[("MySQL")]
  ST -.->|"未設定"| JF[("JSONファイル<br/>再起動で消える")]
  SG -->|"MANUS_API_URL / KEY"| MO[("Manus Private Storage")]
  SG -.->|"未設定"| LD[("ローカルディスク<br/>再起動で消える")]
```

- `Dockerfile` が画面（`src/` → `dist/`）とサーバー（`server/`）を1つのイメージにまとめます。
- **つなぐときに外から渡すものは環境変数だけ**です（7章）。コードの書き換えは要りません。
- 画面はログイン前でも表示されます（画面の中でログインします）。曲・音源・解析のAPIは、すべてログインが必要です。

## 2. 画面とサーバーのつなぎ目（APIの対応表）

画面からサーバーを呼ぶのは `src/lib/api.ts` だけです。下の表の「画面の関数」がこのファイルの中にあります。

| API | サーバーの窓口 | 画面の関数（src/lib/api.ts） | 呼んでいる場所 |
|---|---|---|---|
| `GET /api/health` | `routes/auth.mjs` | `fetchApiHealth` | `hooks/useApiSync.ts` |
| `POST /api/auth/login` | `routes/auth.mjs` | `loginOnServer` | `hooks/useAuth.ts` |
| `POST /api/auth/refresh` | `routes/auth.mjs` | `refreshSessionOnServer` | `hooks/useAuth.ts` |
| `GET /api/songs` | `routes/songs.mjs` | `listSongsOnServer` | `hooks/useApiSync.ts` |
| `POST /api/songs` | `routes/songs.mjs` | `createSongOnServer` | `hooks/useApiSync.ts` |
| `GET /api/songs/<id>` | `routes/songs.mjs` | `fetchSongById` | `hooks/useApiSync.ts` |
| `PATCH /api/songs/<id>` | `routes/songs.mjs` | `patchSongOnServer` | `hooks/useApiSync.ts` |
| `POST /api/songs/<id>/youtube` | `routes/songs.mjs` → `youtube.mjs` | `importYouTubeOnServer` | `App.tsx` |
| `POST /api/songs/<id>/analysis` | `routes/songs.mjs` → `worker.mjs` | `requestAnalysisOnServer` | `App.tsx` |
| `POST /api/songs/<id>/lyrics/align` | `routes/songs.mjs` → `lyrics-align.mjs` | `alignLyricsOnServer` | `App.tsx` |
| `POST /api/songs/<id>/assets` | `routes/assets.mjs` | `uploadAssetToServer` | `hooks/useUploadQueue.ts` |
| `GET /api/songs/<id>/assets/<assetId>/url` | `routes/assets.mjs` | `fetchAssetSignedUrl` | `App.tsx` `hooks/useApiSync.ts` `hooks/useUploadQueue.ts` |
| `DELETE /api/songs/<id>/assets/<assetId>` | `routes/assets.mjs` | `deleteAssetOnServer` | `App.tsx` |
| `GET /api/jobs/<id>` | `routes/jobs.mjs` | `fetchJobOnServer` | `hooks/useApiSync.ts` |
| `POST /api/jobs/<id>/retry` | `routes/jobs.mjs` | `retryJobOnServer` | `App.tsx` |
| `GET /api/files/<署名トークン>` | `routes/files.mjs` | （上の `.../url` で受け取ったURLを `<audio>` などが直接読む） | `components/DashboardView.tsx` など |

`src/lib/api.ts` に関数を足したのにこの表に書かないと、テスト（`server/test/file-map.test.mjs`）が失敗します。

## 3. 解析ジョブの流れ（サーバー）

`worker.mjs` が上から順に呼びます。各段は前の段の出力だけを受け取ります（部品の詳しい入出力は9章）。

```mermaid
flowchart TD
  W["worker.mjs<br/>ジョブを1件ずつ処理"] --> AI["analysis-inputs.mjs<br/>使う音源を選ぶ"]
  W -->|"ffprobe"| META["曲の長さ・サンプルレート"]
  W --> AE["audio-envelope.mjs<br/>10msと0.5msのエネルギー列<br/>（全体・高音域・低音域・各ステム）"]
  W -.->|"オンのときだけ"| AS["auto-stems.mjs<br/>自動ステム分離のつなぎ役"]
  AS --> SEP["stem-separation.mjs<br/>Demucs を子プロセスで実行"]
  AS -->|"分けた各パートも解析の材料に"| AE
  AE --> RA["rhythm-analysis.mjs<br/>オンセット → テンポ候補 → 拍の階層"]
  RA --> BT["beat-timing.mjs<br/>拍の当てはめ・ノリ・10秒判定"]
  RA --> TO["tempo-octave.mjs / tempo-map.mjs<br/>テンポ変化の区間"]
  W --> CC["chord-candidates.mjs<br/>コード候補（PCMも作る）"]
  CC -->|"PCM"| MA["meter-analysis.mjs<br/>8分の拍 → 小節の頭らしさ"]
  RA -->|"song.rhythm"| MA
  MA --> PT["pulse-tracker.mjs<br/>ゆるやかなテンポ変化に追従"]
  MA --> BF["beat-features.mjs<br/>アクセント（低音・和音・アタック）"]
  MA --> MM["meter-map.mjs<br/>小節の区切りと拍子（動的計画法）"]
  W --> CT["contracts.mjs<br/>保存する形をチェック"]
  CT -->|"問題があれば警告に"| SAVE["store.mjs に保存"]
```

## 4. 解析結果のつなぎ目（サーバーが保存する形 → 画面が読む関数）

保存する形は `server/contracts.mjs` に1か所で決めてあります。ワーカーは毎回これでチェックして、形が崩れていたら「内部チェック：…」という警告を出します。

| サーバーが保存する項目 | 作るファイル | 形のチェック | 画面で読む関数 |
|---|---|---|---|
| `song.rhythm.tempo.bpm` ・ `phaseOffsetSec` ・ `beatGrid` | `rhythm-analysis.mjs` / `beat-timing.mjs` | `checkRhythm` | `normalizeServerRhythm`（`lib/rhythm.ts`） |
| `song.rhythm.tenSecondWindows` | `beat-timing.mjs` の `validateTimingWindows` | `checkRhythm` | そのまま表示。手動補正後は `lib/timing-windows.ts` が同じ計算をやり直す（一致はテストで保証） |
| `song.rhythm.timing`（基準の音源・ノリ・基準のオンセット） | `beat-timing.mjs` の `fitGridWithAnchor` | `checkRhythm` | `parseTimingSummary`（`lib/rhythm.ts`） |
| `song.rhythm.tempoMap` ・ `variableBeatGrid` | `beat-timing.mjs` の `fitVariableGrid` | — | `parseVariableBeatGrid`（`lib/rhythm.ts`）→「テンポ追従」 |
| `song.rhythm.meterMap`（拍子の時間表） | `meter-analysis.mjs` の `analyzeMeterAndTempo` | `checkMeterMap` | `normalizeServerRhythm` → `timelineFromAnalysis`（`lib/timeline.ts`） |
| `song.rhythm.tempoTimeline`（テンポの時間表） | 同上 | `checkTempoTimeline` | 同上 |
| `song.manualTimeline`（手で直した時間表） | 画面が `PATCH` で保存 | `validManualTimeline`（`routes/songs.mjs`） | `activeTimeline` → `timelineBeats`（`lib/timeline.ts`）→ クリック |
| `song.autoStems`（自動分離したステム） | `auto-stems.mjs` | `checkAutoStem` | `usableAutoStems`（`lib/song-sync.ts`）→ `usePlayback` のステム再生 |
| `song.chordCandidates` | `chord-candidates.mjs` | — | `mergeRestoredSong` / `applyAnalyzedSong`（`lib/song-sync.ts`） |
| `song.audioMeta`（警告もここ） | `worker.mjs` | — | `mergeRestoredSong` / `applyAnalyzedSong` |

**拍子の一覧は1つだけです。** `server/contracts.mjs` の `ALLOWED_METERS` と `src/lib/meters.ts` の `METER_OPTIONS` は同じ内容で、自動推定が出す拍子もすべてこの中に入ります（`server/test/contracts.test.mjs` で保証）。

**サーバーから画面までの通しテスト**：`server/test/contracts.test.mjs` が「合成曲 → サーバーの解析 → 形チェック → 画面側の読み取り → クリック用の拍」を1本で流します。どこかのつなぎ目を変えて形が合わなくなると、ここで落ちます。

## 5. 画面の組み立て

```mermaid
flowchart TD
  M["main.tsx"] --> A["App.tsx<br/>曲データの状態を持つ"]
  A --> UA["hooks/useAuth.ts"]
  A --> US["hooks/useApiSync.ts"]
  A --> UQ["hooks/useUploadQueue.ts"]
  A --> UP["hooks/usePlayback.ts"]
  UA --> API["lib/api.ts<br/>サーバーへの唯一の窓口"]
  US --> API
  UQ --> API
  A --> API
  US --> SS["lib/song-sync.ts"]
  SS --> RH["lib/rhythm.ts"]
  RH --> TW["lib/timing-windows.ts"]
  UP --> CS["lib/click-scheduler.ts"]
  A --> V["components/*.tsx<br/>各画面（表示と入力だけ）"]
```

- **components（各画面）はサーバーを直接呼びません。** 必要なデータと操作は `App.tsx` から props で受け取ります。
- **計算は lib に置き、React に依存させません。** だから `node --test` でそのまま確かめられます。

## 6. 練習プレイヤーの時計（クリックとカウントイン）

- クリックは `hooks/usePlayback.ts` が25msごとに、0.12秒先までの拍を **AudioContext の時計で予約**します（予約の計算は `lib/click-scheduler.ts`）。
- 再生位置は `<audio>` から直接読み、時計を補間し、直近1秒の値をならして使います。位置と時計が3回続けて合うまで予約しません。
- カウントインは**プリロール**です。曲を聞こえない音量で少し前から流し、その曲の実際の拍でカウントを鳴らして、選んだ位置で音を出します。
- **ステム再生**：ステムは本体の `<audio>` の位置に追いかけて鳴らします。250msごとにずれを測り、6ms以内なら何もしない、50ms以内なら再生速度を最大±3%変えて寄せる、それより大きければ位置を飛ばします（`lib/stem-sync.ts` の `stemCorrection`）。ステムで鳴らしている間、本体は聞こえない音量で時計役だけを続けます。
- **クリックの元**は、優先順に「手で直した時間表 → テンポ追従（オンのとき）→ 一定テンポの拍」です（`App.tsx` の `clickRhythm`）。

## 7. 公開するときに渡すもの（環境変数）

| 変数 | 必須 | 内容 |
|---|---|---|
| `PULSEROOM_AUTH_SECRET` | ○ | 32文字以上のランダムな文字列 |
| `PULSEROOM_LOGIN_CODES` | ○ | `メール:コード,メール:コード`（コードは12文字以上）。友達の追加はここに足すだけ |
| `DATABASE_URL` | ○（データを残すなら） | Managed MySQL の接続先 |
| `MANUS_API_URL` ・ `MANUS_API_KEY` | ○（音源を残すなら） | Manus Private Storage |
| `PULSEROOM_TRUST_PROXY` | 推奨 | `1`（HTTPSのプロキシの後ろで動くとき） |
| `PULSEROOM_SESSION_TTL_DAYS` | 任意 | ログインの有効日数（初期値30） |
| `PULSEROOM_STEM_SEPARATION` | 任意 | `demucs` で自動ステム分離をオン（Docker の `--build-arg STEM_SEPARATION=demucs` で自動設定） |
| `PULSEROOM_DEMUCS_MODEL` | 任意 | `htdemucs`（初期値）または `htdemucs_6s`（ギター・ピアノも分ける） |

`PULSEROOM_ENV=production` ・ `PULSEROOM_SAME_ORIGIN=1` ・ ポート ・ 画面の置き場所は `Dockerfile` に書いてあるので、渡す必要はありません。足りない設定があると、サーバーは理由を表示して起動しません（`server/config.mjs` の `productionProblems`）。

公開後は `GET /api/health` で確認します。`"store":"mysql"` と `"storage":"manus-private"` になっていれば、データと音源が残る設定です。

## 8. 新しいファイルを足すとき

1. 1行目に `// [役割] …` を書く（ないとテストが失敗します）。
2. `node scripts/file-map.mjs` で [FILE_MAP.md](FILE_MAP.md) を作り直す。
3. サーバーのAPIを足したら、2章の表と `src/lib/api.ts` を合わせる。

## 9. 部品カタログ（受け取るもの・返すもの・呼ぶ側・テスト）

つなぐときは、この表の「受け取るもの」をそろえて呼び、「返すもの」を次の部品に渡すだけです。時刻はすべて**秒（小数点以下6桁まで）**、BPMは**1分あたりの拍数**です。

### サーバー（解析）

| 部品（ファイル → 関数） | 受け取るもの | 返すもの | 呼ぶ側 | テスト |
|---|---|---|---|---|
| `audio-envelope.mjs` → `decodeAudioEnvelope(path, opts)` | 音源ファイル、`{ sampleRate:48000, frameSamples:480, fineHopSamples:24, filter? }` | `{ envelope:[{rms,peak}], frameSec, fine, fineHopSec, durationSec }` | `worker.mjs` / `auto-stems.mjs` | `audio-envelope.test.mjs` |
| `rhythm-analysis.mjs` → `analyzeRhythmSources(sources, durationSec, { sampleRate })` | `[{ label, envelope, frameSec, fine, fineHopSec }]`（label は `main` / `band_high` / `band_low` / パート名） | `song.rhythm` の本体（tempo・phaseOffsetSec・beatGrid・timing・tenSecondWindows・tempoMap・variableBeatGrid） | `worker.mjs` | `rhythm-analysis.test.mjs` ・ `beat-level.test.mjs` |
| `rhythm-analysis.mjs` → `chooseBeatLevel(candidates, onsets)` | テンポ候補 `[{ bpm, confidence }]`、オンセット `[{ timeSec, strength }]` | 選んだ候補（拍の階層：162か108か、200か100か） | `analyzeRhythmSources` | `beat-level.test.mjs` |
| `meter-analysis.mjs` → `analyzeMeterAndTempo(pcm, sampleRate, rhythm, durationSec)` | モノラルPCM（`decodeAudioPcm`）、上の `rhythm` | `{ meterMap, tempoTimeline }`（形は `contracts.mjs`）。材料が足りなければ `null` | `worker.mjs` | `meter-map.test.mjs` ・ `contracts.test.mjs` |
| `meter-map.mjs` → `estimateMeterMap(pulses, opts)` | `[{ timeSec, accent }]`（8分ごと）、`{ pulseUnit:8, beatParity?, offbeatPenalty?, repeatWeight? }`（repeatWeight：1小節前とアクセントの並びが同じなら加点。7拍子のリフ用） | `{ firstDownbeatIndex, bars:[{ startIndex, length, startSec, endSec }], segments }` | `analyzeMeterAndTempo` | `meter-map.test.mjs` |
| `auto-stems.mjs` → `runAutoStems(args)` | `{ mainPath, config, uploadedParts, decode, save?, discard?, separate? }` | `{ sources, summary, stored, warnings }`。例外は投げない | `worker.mjs` | `auto-stems.test.mjs` |
| `stem-separation.mjs` → `separateStems(path, config)` | 音源ファイル、`stemSeparationConfig()` の値 | `{ model, dir, stems:[{ part, path }], cleanup }` | `runAutoStems` | `stem-separation.test.mjs` |
| `contracts.mjs` → `checkRhythm(rhythm, durationSec)` ほか | 保存する直前の値 | 問題の一覧（日本語、空なら合格） | `worker.mjs` ・ テスト | `contracts.test.mjs` |

### 画面（計算）

| 部品（ファイル → 関数） | 受け取るもの | 返すもの | 呼ぶ側 | テスト |
|---|---|---|---|---|
| `lib/rhythm.ts` → `normalizeServerRhythm(raw, fallback, duration?)` | サーバーの `song.rhythm` | 画面用の `RhythmAnalysis`（拍グリッドを作り直す。meterMap・tempoTimeline もここで読む） | `lib/song-sync.ts` | `contracts.test.mjs` |
| `lib/timeline.ts` → `timelineFromAnalysis(rhythm)` | 上の `RhythmAnalysis` | `{ meterRows, tempoRows, firstDownbeatSec }`（自動推定の表） | `App.tsx` | `contracts.test.mjs` |
| `lib/timeline.ts` → `activeTimeline(manual, auto)` | `song.manualTimeline`、自動推定の表 | 使う表（手で直した表があればそちら）と `manual` フラグ | `App.tsx` | `contracts.test.mjs` |
| `lib/timeline.ts` → `timelineBeats(rows, durationSec, sampleRate)` | 使う表 | クリック用の拍 `BeatMarker[]`（`beatInBar` は0始まり） | `App.tsx` の `clickRhythm` | `timeline-grid.test.mjs` ・ `contracts.test.mjs` |
| `lib/song-sync.ts` → `usableAutoStems(song, mainAudioId)` | サーバーの曲データ、今の本体音源のID | 鳴らしてよい自動ステム（今の本体から作られ、アップロード済みでないパート） | `hooks/useApiSync.ts` | `contracts.test.mjs`（形） |
| `lib/stem-sync.ts` → `stemCorrection(driftSec, tempo)` | ステムのずれ（秒、+は先行）、再生速度 | `{ seekToMain, playbackRate }` | `hooks/usePlayback.ts` | `stem-sync.test.mjs` |
| `lib/click-scheduler.ts` | 拍の列・再生位置 | クリックを鳴らす予定 | `hooks/usePlayback.ts` | `click-scheduler.test.mjs` |

### つなぎ方の確認手順

1. `npm run test:api` がすべて合格すること（つなぎ目の通しテストを含む）
2. 部品を差し替えたら、その部品の「返すもの」が `server/contracts.mjs` の形のままかを `contracts.test.mjs` で確かめる
3. 本番の解析で「内部チェック：…」という警告が出たら、そこに書かれた項目のつなぎ目が崩れている
