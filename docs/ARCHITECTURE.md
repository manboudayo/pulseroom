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

```mermaid
flowchart TD
  W["worker.mjs"] --> AI["analysis-inputs.mjs<br/>どの音源を使うか"]
  W -->|"ffprobe"| META["曲の長さ・サンプルレート"]
  W --> AE["audio-envelope.mjs<br/>10msと0.5msのエネルギー列"]
  AE --> RA["rhythm-analysis.mjs<br/>オンセット → テンポ候補"]
  RA --> TM["tempo-map.mjs<br/>テンポ変化の大まかな区間"]
  RA --> BT["beat-timing.mjs<br/>オンセット補正・拍の当てはめ<br/>ノリの分離・10秒の厳格判定<br/>テンポ変化の当てはめ"]
  BT --> STATS["stats.mjs"]
  RA -.->|"当てはめ失敗時の予備"| VBG["variable-beat-grid.mjs"]
  W --> CC["chord-candidates.mjs<br/>音源 → コード候補"]
  CC --> CE["chord-estimation.mjs"]
  RA -->|"song.rhythm"| SAVE["store.mjs に保存"]
  CC -->|"song.chordCandidates"| SAVE
```

## 4. 解析結果のつなぎ目（サーバーが保存する形 → 画面が読む関数）

| サーバーが保存する項目 | 作るファイル | 画面で読む関数 |
|---|---|---|
| `song.rhythm.tempo.bpm` ・ `phaseOffsetSec` | `rhythm-analysis.mjs` / `beat-timing.mjs` | `normalizeServerRhythm`（`lib/rhythm.ts`）が拍グリッドを作り直す |
| `song.rhythm.tenSecondWindows` | `beat-timing.mjs` の `validateTimingWindows` | そのまま表示。手動補正後は `lib/timing-windows.ts` が同じ計算をやり直す（一致はテストで保証） |
| `song.rhythm.timing`（基準の音源・ノリ・基準のオンセット） | `beat-timing.mjs` の `fitGridWithAnchor` | `parseTimingSummary`（`lib/rhythm.ts`） |
| `song.rhythm.tempoMap` ・ `variableBeatGrid` | `beat-timing.mjs` の `fitVariableGrid` | `parseVariableBeatGrid`（`lib/rhythm.ts`）→ 練習プレイヤーの「テンポ追従」 |
| `song.chordCandidates` | `chord-candidates.mjs` | `mergeRestoredSong` / `applyAnalyzedSong`（`lib/song-sync.ts`）→ 歌詞・セクションタブの候補 |
| `song.audioMeta` | `worker.mjs` | `mergeRestoredSong` / `applyAnalyzedSong` |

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

## 7. 公開するときに渡すもの（環境変数）

| 変数 | 必須 | 内容 |
|---|---|---|
| `PULSEROOM_AUTH_SECRET` | ○ | 32文字以上のランダムな文字列 |
| `PULSEROOM_LOGIN_CODES` | ○ | `メール:コード,メール:コード`（コードは12文字以上）。友達の追加はここに足すだけ |
| `DATABASE_URL` | ○（データを残すなら） | Managed MySQL の接続先 |
| `MANUS_API_URL` ・ `MANUS_API_KEY` | ○（音源を残すなら） | Manus Private Storage |
| `PULSEROOM_TRUST_PROXY` | 推奨 | `1`（HTTPSのプロキシの後ろで動くとき） |
| `PULSEROOM_SESSION_TTL_DAYS` | 任意 | ログインの有効日数（初期値30） |

`PULSEROOM_ENV=production` ・ `PULSEROOM_SAME_ORIGIN=1` ・ ポート ・ 画面の置き場所は `Dockerfile` に書いてあるので、渡す必要はありません。足りない設定があると、サーバーは理由を表示して起動しません（`server/config.mjs` の `productionProblems`）。

公開後は `GET /api/health` で確認します。`"store":"mysql"` と `"storage":"manus-private"` になっていれば、データと音源が残る設定です。

## 8. 新しいファイルを足すとき

1. 1行目に `// [役割] …` を書く（ないとテストが失敗します）。
2. `node scripts/file-map.mjs` で [FILE_MAP.md](FILE_MAP.md) を作り直す。
3. サーバーのAPIを足したら、2章の表と `src/lib/api.ts` を合わせる。
