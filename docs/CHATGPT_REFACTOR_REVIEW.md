# PulseRoom リファクタリング後の解析仕様・実装照合レビュー

- レビュー担当: ChatGPT
- レビュー日: 2026-12-03
- 対象リポジトリ: `manboudayo/pulseroom`
- 基準ブランチ: `master`
- 基準コミット: `1fdb59b7a1499063dd5707f7654984679e02014a`
- 対象: 指定された解析仕様、server、frontendの読み取り専用照合
- 変更範囲: 本ファイルの新規追加のみ

> 本書はコードと既存仕様の照合レビューであり、実装変更・テスト実行・性能保証を意味しない。受け入れテスト仕様と提案書は現在masterにmergeされていない専用ブランチ上の文書を参照した。コード判定は必ず基準コミットのmasterを優先する。

## 0. 総合判定

**解析jobの入力世代保護と、暫定rhythm候補のworker接続は実装されている。一方、音源に対する実BPM精度・onsetベースのdrift検証・正式な解析JSON契約・Frontendへの結果反映は未完成。**

現時点の実装を「最終BPM解析済み」「10秒drift検証済み」「歌詞alignment済み」と扱ってはいけない。

| 領域 | 判定 | 根拠・注意 |
|---|---|---|
| asset変更時のanalysisRevision管理 | **受け入れ可能（範囲付き）** | upload/deleteでrevisionを進め、job snapshotとworker commit直前の照合を行う |
| 旧jobによる新結果の上書き防止 | **受け入れ可能（範囲付き）** | 世代・asset ID一致を保存直前に確認。ただし実worker競合を再現する統合テストは不足 |
| server/workerのasset選択ロジック | **実装一致・意味は要修正** | 同じhelperを使用。ただし全stored stemを採用し、confirmedStemPartsによる絞り込みではない |
| BPM候補生成 | **暫定実装** | 100ms RMS envelopeのautocorrelation候補。onset/phase根拠なし |
| beatGrid | **暫定実装** | 最上位候補から等間隔gridを生成。observed/interpolatedの区別なし |
| tempoMap | **未実装** | statusがnot_implemented |
| 10秒窓 | **構造のみ一部実装** | 半開区間処理の基本はあるが、onset残差・drift slopeを計測していない |
| quality | **部分実装** | overall/tempo statusはあるが、featureごとの契約・状態が不足 |
| audioFeatures | **現行v1を保存** | 48kHz mono、4,800 samples/100ms。端数frameはenvelopeに出ない |
| lyrics/sectionsの自動解析 | **未実装** | workerは本文を変更しないが、revision/hash・alignment候補・手動確定の分離もない |
| Frontend job polling | **接続済み・結果契約不整合** | pollingはあるがserver rhythmをfrontend型へ変換せず直接代入 |
| 実ファイルupload・署名URL取得 | **接続実装済み（E2E確認は未了）** | master `1fdb59b`でupload queueとURL取得を追加。main playerへのURL反映・再起動後の再取得・失敗時retryは未確認/不足 |

## 1. レビュー対象と参照状態

### 1.1 masterで確認したファイル

基準コミット `1fdb59b7a1499063dd5707f7654984679e02014a` の次のファイルを確認した。

- `server/analysis-inputs.mjs`
- `server/routes/jobs.mjs`
- `server/routes/songs.mjs`
- `server/routes/assets.mjs`
- `server/worker.mjs`
- `server/rhythm-analysis.mjs`
- `server/audio-envelope.mjs`
- `server/test/unit.test.mjs`
- `server/test/worker.test.mjs`
- `src/domain/music.ts`
- `src/domain/project-storage.ts`
- `src/App.tsx`

### 1.2 仕様書の所在

以下の仕様書は取得して内容を確認できたが、いずれもmasterには含まれていない。

| 文書 | 確認したbranch | masterとの状態 |
|---|---|---|
| `docs/CHATGPT_AUDIO_ANALYSIS_SPEC.md` | `chatgpt/audio-analysis-spec` | 専用branchのみ |
| `docs/CHATGPT_ACCEPTANCE_TESTS.md` | `chatgpt/audio-analysis-tests` | 専用branchのみ |
| `docs/CHATGPT_ANALYSIS_CONTRACT_PROPOSAL.md` | `chatgpt/analysis-contract-proposal` | 専用branchのみ |

これらのbranchはmasterより古い基点から分岐している。今回のレビューは、文書の要件を現在masterのコードに照合したものであり、仕様書branchのコードをmasterの現行実装と見なしていない。

### 1.3 レビュー上の優先順位

1. 現行masterの実コード・API挙動
2. `CHATGPT_ANALYSIS_CONTRACT_PROPOSAL.md` の互換性方針
3. `CHATGPT_ACCEPTANCE_TESTS.md` の受け入れ条件
4. `CHATGPT_AUDIO_ANALYSIS_SPEC.md` の将来設計

仕様書に書かれた要件がコードに存在しない場合は、実装済みと判定しない。

## 2. 受け入れ可能な実装

### 2.1 analysisRevision / inputAssetIdsによる入力世代管理

**判定: 受け入れ可能。ただしasset変更を中心とする現行範囲に限る。**

確認できた流れ:

1. song作成時に `analysisRevision: 0` を初期化する。
2. `POST /api/songs/:id/analysis` で現在の `analysisRevision` と `analysisInputAssetIds(song)` をjobへsnapshot保存する。
3. asset upload / replace / delete時に `bumpAnalysisRevision(song)` を実行する。
4. 同じ曲のqueued/running jobを `superseded` にし、active `analysisJobId` を必要に応じてclearする。
5. workerは結果保存前に現在のrevisionとasset ID配列を再取得し、job snapshotと一致しなければ保存しない。

これは受け入れテストの「入力差し替え後に旧解析結果を採用しない」という基本要件に合致する。

**残る注意点**

- 現行revisionは主にasset変更を表し、解析設定・アルゴリズムversion・ステム採用設定を完全には表現していない。
- 完了job再利用判定はsong ID、revision、inputAssetIds中心であり、algorithm/config versionを含まない。アルゴリズム更新後に古いsucceeded jobを再利用する可能性がある。
- 実workerが解析途中にassetを差し替えられたケースを直接再現するテストを追加すべき。現行テストはhelperのsupersede動作とupload後のrevision更新を確認するが、workerの処理途中で旧jobが結果保存を試みる競合全体を十分には証明していない。

### 2.2 serverとworkerで共通のasset選択helperを使用

**判定: コード上の一致は受け入れ可能。選択対象の意味は要修正。**

`analysisInputAssetIds` とworkerの両方が `selectAnalysisTargets` を使用しているため、job snapshotとworkerが別々の選択規則を持つ問題は解消されている。

ただし現在の選択規則は次の通り。

- main: `song.assets` の末尾から探した、storageKeyを持つ最新の `kind === "audio"` asset
- stems: `song.stems` のうちstorageKeyを持つ全asset

**未解決の意味上の問題**

- helperは `confirmedStemParts` と `instrumentConfirmationStatus` を参照しない。
- したがって「全体ミックス＋確認済みステム」というAPI/UI上の説明に対し、実際の選択は「全体ミックス＋保存済みstemすべて」である。
- confirmedStemPartsを変更しても、songs PATCHではanalysisRevisionを更新せず、active jobもsupersedeしない。
- main選択は `sourceAssetId` ではなく「最新の保存済みaudio asset」である。複数main音源の選択仕様を明文化する必要がある。

推奨案: `selectAnalysisTargets` を正式な採用規則の唯一の実装にし、confirmedStemPartsに従ってstemを選ぶ。採用パートや解析設定が変わる場合は、job snapshotにその設定も含めて比較する。mainの選択もsourceAssetIdを正本にするか、最新uploadを正本にするか決めてテストで固定する。

### 2.3 job lifecycleと機能品質の分離

**判定: 基本方針は受け入れ可能。**

workerはjobを `succeeded` にできる一方、保存するrhythmでは `quality.overall = low_confidence` または `insufficient_evidence`、tempoも `low_confidence` 等を返す。

これは「job処理が完了した」と「BPM解析が高信頼で完了した」を同じ状態にしない点で正しい。

ただし、現行の機能別状態は提案書のstatus語彙をすべて実装していない。後述のAPI契約整理が必要。

### 2.4 lyrics本文のworker非変更

**判定: 現状のworker動作については受け入れ可能。**

確認したworkerは `audioMeta`、`audioFeatures`、`rhythm` を更新するが、`lyricsText`、`lyricLines`、`sections` を直接変更しない。

ただし、これは「非破壊の自動alignment契約が実装済み」という意味ではない。現状はalignment自体が未実装であり、本文revision/hash・自動候補・手動確定値の分離は未実装。

## 3. server追加実装が必要

### 3.1 入力snapshotをasset IDだけから拡張

現在の `inputAssetIds` はassetの同一性を確認するには有効だが、解析の意味を変える設定を完全には表現しない。

追加候補:

- 採用したmain asset ID
- 採用stem IDとpart
- confirmedStemPartsまたは確定済み入力構成
- algorithmVersion
- configVersion
- 必要に応じて音源content hash、decoder/feature method

完了jobの再利用条件にもalgorithmVersion/configVersionを含める。アルゴリズムが更新された場合、旧versionのsucceeded結果を現行結果として返さない。

### 3.2 confirmedStemPartsとrevisionの整合

現在の `validateSongPatch` は `confirmedStemParts` と `instrumentConfirmationStatus` を受け付けるが、その変更でrevisionを進めない。

推奨:

1. 採用ステム集合を解析入力snapshotに含める。
2. 採用ステム集合が変わった場合は旧jobをsupersedeする。
3. 新jobを作成するときは同じsnapshotをworkerへ渡す。
4. workerがsnapshot対象以外のstemを解析しない。
5. upload endpointの「確認済みパートのみupload可能」という制約と、解析対象の選択規則を一致させる。

### 3.3 BPM候補生成は最終判定に昇格させない

現行 `estimateTempoCandidates` は100ms envelopeをautocorrelationし、BPM範囲40〜240、step 0.01で候補を列挙する。

ただし、相関計算で使うlagは `round((60 / bpm) / frameSec)` であり、100ms frameではlagが整数frame単位に量子化される。多数の異なる小数BPMが同じlagを共有し、同じ相関値になる。したがって候補値が小数第2〜3位まで表示されても、その桁の精度を音源から観測できたとは言えない。

また、候補が複数あっても現行コードは上位候補を選び、`tempo.bpm`へ入れる。半/倍テンポ候補のペア検出・曖昧性判定・人間の選択はまだない。

推奨:

- 100ms envelope候補はprovisionalとして維持する。
- 高解像度onset/novelty系列を追加して候補とphaseを再評価する。
- 半/倍候補の関係とscore差を記録する。
- 曖昧性が解消しない場合は `tempo.bpm: null` と候補配列を返す。
- `selectedBpm` はユーザー確定値として別保存し、自動候補で上書きしない。

### 3.4 onset抽出・複数source consensus

現在の `mergeEnergySources` はRMS系列を同じindex同士で重み付き平均する処理であり、onset抽出やsource間の拍頭コンセンサスではない。

現状不足:

- onset時刻とstrengthの抽出
- sourceごとのoffset/同期推定
- stem間のduration差・offset補正
- sourceごとの品質・重みの根拠
- onset対応付けと外れ値除外
- mixとstemの候補不一致診断

workerはffprobeでstemとmainのduration差・sampleRate差をwarningにできるが、解析前にstemを時間整列していない。 `mergeEnergySources` はsource labelをスコア計算に使わず、default weight 1でindex整列を仮定する。

### 3.5 10秒窓のdrift検証を実装

現在の `validateBeatWindows` は生成済みbeatGridの拍間隔を集計するだけである。観測onsetとの残差を計算していないため、音源に対するdriftを検証していない。

必要な実装:

- onset-to-beat matching
- 各窓のobservedCount / matchedOnsetCount / interpolatedBeatCount
- median residual、MAD、p95/max residual
- residual slope（ms/sec等、符号定義を固定）
- 連続窓での同方向drift検出
- 窓ごとの `ok` / `warning` / `needs_review` / `insufficient_evidence`
- 全体qualityへの集約理由

現行windowには `observedIntervalSec` があるが、これは予測grid自身の平均間隔であり、実際のonsetとの誤差ではない。UIに「drift検証済み」と表示してはいけない。

### 3.6 10秒窓の境界・末尾

現行実装は通常の窓について `timeSec >= start && timeSec < end` を使っており、境界beatの二重計上防止の基本方針は正しい。

ただし、最後の窓だけ `end === duration` の場合に `timeSec <= end` としており、音源durationちょうどのbeatを含める。受け入れ仕様の半開区間 `[startSec, endSec)` と厳密には一致しない。また `buildBeatGrid` もdurationちょうどのbeatを含み得る。

推奨: 音源上の有効時間範囲を `[0, durationSec)` として統一し、durationSecちょうどのbeatを含めない。末尾窓は `[20, 23.4)` のように実durationで閉じ、次の窓は生成しない。境界・duration一致のfixtureを追加する。

### 3.7 audioFeatures診断

現行workerはFFmpegで48kHz mono float32へ変換し、RMS/peak envelopeを保存する。worker指定は `frameSamples=4800`、すなわち100msである。

一方、decoderのdefaultは480 samples（48kHzで10ms）。受け入れテスト仕様のPCM基本テストも10ms設定を前提にしている。低レベル関数テストとworker本番設定を区別し、どのframe設定をどの機能に使うか文書・fixtureで固定する必要がある。

現行不足:

- clipping件数/割合
- NaN/Infinity件数と安全な処理
- stereo L/R個別診断・位相相殺の検出
- 無音/極小信号のfeature quality
- 末尾の端数frame情報（現状はenvelopeへ出さず、sampleCount/durationSecには含める）
- envelope抽出済みとonset/BPM解析済みの明確なfeature status

また、PCM値は `[-1,1]` にclampされるが、clippingを検出・報告するカウンタはない。mono化後のデータだけでは、L/R逆相による相殺の診断もできない。

## 4. frontend追加実装が必要

### 4.1 server rhythmとfrontend RhythmAnalysisの型が不一致

**優先度: P0（解析結果反映前に解消必須）**

serverの `song.rhythm` は概ね次の構造を返す。

- `schemaVersion`
- `algorithmVersion`
- `quality`
- `tempo: { status, bpm, selectedBpm, candidates }`
- `beatGrid: { status, source, bpm, beats }`
- `tempoMap: { status, segments }`
- `windowValidation: { status, windows }`

一方、`src/domain/music.ts` の `RhythmAnalysis` は次を要求する。

- `globalBpm: number`
- `tempoMap: TempoPoint[]`
- `beatGrid: BeatMarker[]`
- `featureEvents: FeatureEvent[]`
- `windows: VerificationWindow[]`
- `sampleRate`、`durationSec`、`timeResolutionSec`、`status`、`note`

さらに `src/App.tsx` のpolling完了処理は、GET songの `rhythm` をfrontend型へ変換せず `current.rhythm` へ直接代入している。

その後、画面側は `project.rhythm.beatGrid.reduce(...)`、`globalBpm`、`windows.length` 等を参照する。serverのbeatGridは配列ではなくobjectであるため、直接代入後に `reduce` を呼ぶとruntime errorになる可能性が高い。型アサーションはruntime validation/変換の代わりにはならない。

推奨:

1. API response専用のserver rhythm typeを定義する。
2. API responseをruntime decoderで検証する。
3. serverの `tempo.bpm` / `selectedBpm` をUI用のeffective BPMへ変換する。
4. `beatGrid.beats`、`tempoMap.segments`、`windowValidation.windows` をUIモデルへ明示的にmapする。
5. 未実装・低信頼・候補状態を失わず保持する。
6. decoderが不正/未知versionを受け取った場合はfallback表示にし、アプリをクラッシュさせない。

### 4.2 provisional rhythmと最終解析結果の表示区分

server job resultには `rhythmCandidate: true` があり、rhythm自体も `low_confidence` / `insufficient_evidence` を返す。これは暫定候補であることを示す正しい情報である。

しかしfrontend側の `AnalysisStatus` は `idle | queued | analyzing | ready | needs_review | failed` で、serverの機能別status語彙を保持できない。pollingはjob `succeeded` を一律 `needs_review` にし、その後server rhythmを直接代入する。

必要なUI状態:

- job lifecycle: queued / running / succeeded / failed / superseded
- tempo feature: candidate / low_confidence / needs_review / succeeded / insufficient_evidence / not_implemented
- beatGrid feature: provisional / succeeded / not_implemented等
- driftValidation: not_implemented / insufficient_evidence / succeeded等
- lyricAlignment / sectionDetection: not_implemented等

jobがsucceededだから「BPM解析完了」と表示しない。暫定BPM候補と確定BPMを別表示し、`selectedBpm`がない状態を確定値のように表示しない。

### 4.3 pollingとAPI同期の競合

polling自体には `AbortController` があり、job ID変更時に古いpollを停止する構造がある。これは受け入れ可能な改善である。

ただし、次の問題を追加で整理する必要がある。

- `syncToApi` のPATCH payloadに `rhythm` が含まれ、server側PATCHも `rhythm` を受け入れる。
- workerが解析結果を `song.rhythm` に保存した後、古いfrontend stateを含むPATCHが到着すると、server結果を古いrhythmで上書きする可能性がある。
- AbortControllerによるclient側abortは、serverが既に受信・処理したPATCHの取り消しを保証しない。
- `apiCreateInFlightRef` は同時POSTをまとめるが、effect cleanup後にPOSTがserverで成功し、cancelledフラグによりID反映だけが抑止された場合、後続effectが別POSTを行う可能性をテストで確認すべき。

推奨:

- `rhythm` はserver-owned fieldとして扱い、通常のfrontend PATCH payloadから除外する。またはserver側でユーザー編集用rhythmと解析結果を別fieldへ分ける。
- PATCHにrevision/ETag等の楽観ロックを導入し、古い更新を拒否する。
- create in-flightの結果をcancel後も安全に回収できる設計にし、重複POSTを防ぐ。
- job ID・song ID・analysisRevisionの対応が一致する結果だけ画面へ適用する。

### 4.4 upload queueと署名URL再生の接続（master 1fdb59bで追加）

masterの追加コミット `1fdb59b7a1499063dd5707f7654984679e02014a` で、Frontendからserverへのasset upload導線が追加された。

確認できた内容:

- API songがreadyになるまでmain audio / stem / attachmentをpending queueへ保持する。
- API song作成後、`POST /api/songs/:id/assets` へファイルをuploadする。
- upload成功後、assetの `/url` endpointから署名URLを取得する。
- stemは取得したURLを `stemUrls` に設定する。
- API upload失敗時はlocal fallbackを維持し、失敗項目をqueueへ戻す意図がある。

したがって、現行masterでは「Frontendからserverへのuploadが未接続」という以前の判定は更新する。ただし、次の点から「署名URLによるmain音源再生まで完成」とはまだ判定できない。

1. main audio upload成功時、assetの `localUrl` には署名URLを設定するが、audio elementが参照する `audioUrl` stateはこの処理で更新されない。main playbackは `importAudio` 時に作ったblob URLを使い続ける。
2. `toPersistableProject` は `localUrl` を保存対象から外す。再読み込み後にserver asset一覧を取得して署名URLを再取得する処理は、確認した `App.tsx` にはない。
3. upload失敗時はpending queueへ戻すが、retryを起動するstate/dependency更新がこのeffect内に見当たらない。新たなupload等が起きない場合、自動retryが再実行されない可能性がある。
4. upload requestをAbortControllerで中断した場合、server側で既にuploadが完了しているかを照合する仕組みは確認できない。再送時の重複assetや孤立assetを検証すべき。
5. signed URL responseの `expiresAt` を保存・利用していない。長時間再生や再読み込みに備え、期限切れ時の再取得方針が必要。

推奨:

- main audioも署名URLを `audioUrl` へ適用し、signed URL失効時に再取得する。
- 起動時にserver song/asset情報を取得し、localStorageのlocal assetと統合する。
- upload idempotencyまたはlocalId→server assetIdの永続mappingを設け、abort/retryで重複を作らない。
- retry queueに明示的な再試行トリガーと上限・エラー状態を設ける。
- upload→署名URL取得→main/stem再生→ページ再読み込み後の再生をE2Eで確認する。

## 5. API契約変更または明文化が必要

### 5.1 canonical rhythm schema

現行serverの暫定JSONは提案書の将来schemaと一致しない。

| 項目 | 現行server | 提案契約 | 必要な対応 |
|---|---|---|---|
| schemaVersion | number `1` | string `"1.0.0"` | versionの型と互換方針を決定 |
| tempo.bpm | 上位候補を設定 | 曖昧ならnull推奨 | 候補選択・曖昧性判定を実装 |
| tempo.selectedBpm | 成功候補時null | user-confirmed value | 保存先・更新APIを決定 |
| tempo.candidates | bpm/lagFrames/score | rank/score/evidence等 | score意味と候補構造を固定 |
| tempo.ambiguity | なし | half_double等 | 判定ロジック追加 |
| tempoMap | status/segments | segmentsの定義あり | segment schemaと状態を固定 |
| beatGrid | status/source/bpm/beats | beatIndex/timeSec/sampleIndex/evidence等 | beat schema変換・保存を実装 |
| quality | overall/reason | overall/features/warnings/reasons | feature statusを追加 |
| windowValidation | status/windows | observed/matched/residual/slope等 | 実drift計測を追加 |
| lyricAlignment | なし | revision/hash/candidates | 未実装statusを返すか、別APIで導入 |

提案書は現行APIの説明ではなく、将来の契約提案である。これをそのまま現行レスポンスだとfrontendが仮定してはいけない。

### 5.2 audioFeatures versionと精度

現行:

- `audioFeatures.version = 1`
- `method = "ffmpeg-f32le-rms-peak"`
- decoder出力: 48,000 Hz mono
- worker指定: `frameSamples = 4,800`
- `frameSec = 0.1`
- envelope entry: `rms`、`peak`、`startSample`

`startSample` は整数サンプル位置として保持され、時刻は `startSample / sampleRate` から導出できる。48kHzなら1 sampleは約20.833 microsecondsである。

ただし、100ms envelopeから得られる時間方向の証拠は100ms単位であり、JSONの小数桁や9桁のtimeSec出力は推定精度を保証しない。高解像度onset処理を導入する場合は、そのfeatureのframe/hopを別途記録する。

### 5.3 10秒窓の閾値

既存仕様書には初期目標としてmedian residual 20ms未満、MAD 20ms未満、50ms超や連続driftによるneeds_review等が記載されている。しかし現行serverはonset residualを計測していないため、これらの閾値を適用できない。

閾値は固定値としてコードへ先に埋め込まず、合成fixtureと権利上利用可能な実音源で校正し、configVersionと一緒に記録する。

### 5.4 lyrics / sections

現行APIは `lyricsText`、`lyricLines`、`sections` をPATCH可能なユーザーデータとして受け付ける。これらを自動解析workerが変更しない方針は維持する。

将来の契約では少なくとも次を分離する。

- `lyricsText`: ユーザー原文
- `lyricsRevision` または本文hash: alignment候補の入力識別子
- `lyricAlignment.candidates[]`: 自動alignment候補
- `lyricLines`: ユーザーが採用・手動確定したタイムライン
- `sectionCandidates[]`: 自動セクション候補
- `sections`: ユーザーが採用・編集したセクション

現在の `LyricLine` にはorigin/confirmed/revisionがなく、`Section` にも自動候補と手動確定を識別するfieldがない。現状の既存データを一律に「手動確定」と再解釈する前に、移行方針を決めること。

## 6. 現状ではテスト不能・テスト不足

| 要件 | 現在のテスト証拠 | 判定 |
|---|---|---|
| analysisRevision helper / supersede | unit testあり | helper単体は確認済み |
| asset差し替え後のjob snapshot更新 | worker/API testあり | 基本経路は確認済み |
| worker処理中の旧jobが保存を試みる競合 | 対応するrace testを確認できず | テスト不足 |
| algorithmVersion変更時の完了job再利用防止 | 現行reuse条件にversionがない | 未実装 |
| confirmedStemParts変更によるjob無効化 | 該当testを確認できず、revisionにも未反映 | 未実装 |
| server/worker同一asset helper | unit testあり | helperの一致は確認可能。確認済みstem semanticsは別途必要 |
| 127.35 BPMの実推定精度 | 仕様fixtureあり、現行worker testはmetadata/envelope中心 | 現行実装では合格判定不能 |
| 半/倍テンポambiguity | 仕様fixtureあり、現行候補生成に判定ロジックなし | 未実装 |
| onset抽出とsource consensus | 該当する実装なし | 未実装 |
| 無音区間のobserved/interpolated区別 | gridは生成するがevidence fieldなし | 未実装 |
| 実drift residual / slope | 現行windowはgrid間隔集計のみ | 未実装 |
| 最終windowの厳密な半開区間 | final duration endpoint例外あり | 境界test追加が必要 |
| audioFeatures clipping/NaN/stereo診断 | 該当診断field/testを確認できず | 未実装 |
| lyrics本文非破壊 | workerがlyrics fieldを書かない | 現行worker範囲では確認可能 |
| lyric manual timestampの再解析保護 | alignment自体が未実装 | 現状ではE2Eテスト不能 |
| frontend polling結果decoder | 対象frontend動作のtest evidenceを確認できず | テスト不足 |
| server rhythm → frontend RhythmAnalysis | shape不一致 | contract/adapter test必須 |
| stale PATCHによるrhythm上書き | server PATCHがrhythmを許可 | race test必須 |

## 7. 優先順位付きの次工程

### P0 — API契約とデータ所有権の固定

1. server rhythm JSONとfrontend RhythmAnalysisのcanonical schemaを決める。
2. server response専用typeとfrontend runtime decoder/adapterを作る。
3. `rhythm` をserver-ownedにするか、user-editable fieldと解析結果fieldを分離する。
4. stale PATCHがworker結果を上書きしないことを統合テストで証明する。
5. `schemaVersion`、`algorithmVersion`、`configVersion`、analysisRevision、inputAssetIdsの役割を固定する。

### P1 — 入力snapshotと再解析の正確性

1. confirmedStemPartsと実際の解析対象を一致させる。
2. sourceAssetIdと最新main assetのどちらを正本とするか決める。
3. algorithm/config versionをjob reuse keyへ含める。
4. 解析途中のasset差し替えrace testを追加する。
5. asset IDだけでなく必要に応じてcontent hashを記録する。

### P2 — BPM候補からonset-based解析へ

1. 高解像度onset/novelty featureを抽出する。
2. main mixとconfirmed stemsをsource別に解析する。
3. source offsetを補正してonset consensusを作る。
4. BPM候補・半/倍候補・phase候補を評価し、曖昧性を明示する。
5. observed/interpolated beatを区別した連続beatGridを作る。
6. sampleIndexを正本としてbeat時刻を保持する。

### P3 — 10秒driftとquality

1. onsetと予測beatを対応付ける。
2. 半開区間と末尾部分窓のfixtureを追加する。
3. residual、MAD、p95/max、residual slopeを算出する。
4. insufficient_evidenceと欠落beatを区別する。
5. feature-level statusとoverall qualityを集約する。
6. 閾値をfixtureで校正しconfigVersionへ紐付ける。

### P4 — lyrics / sections

1. lyricsRevision/hashの定義を決める。
2. 自動transcriptionとユーザー原文を分離する。
3. 自動alignment候補を別fieldへ保存する。
4. 手動確定timestampを自動再解析から保護する。
5. 自動section候補とユーザー確定sectionsを分離する。

### P5 — 実音源E2Eと公開前検証

1. 現行upload queueの失敗・abort・重複uploadを検証し、retry/idempotencyを整える。
2. main audioへ署名URLを適用し、期限切れ時の再取得を実装する。
3. server song/asset一覧の復元とlocalStorage fallbackを統合する。
4. uploadした実音源でjob→result→frontend表示→再読み込み後の再生までE2E確認する。
5. 権利上利用可能な実音源fixtureでBPM/beat/driftの精度を測定する。
6. 未実装機能をUI/APIで「解析済み」と表示しないことを確認する。

## 8. Manusが勝手に判断してはいけない事項

| 未確定事項 | 推奨案 | 勝手に決めない理由 |
|---|---|---|
| main asset選択の正本 | sourceAssetIdを使うか最新uploadを使うか明文化 | 複数audio assetがある場合に入力が変わる |
| confirmedStemPartsの意味 | confirmedかつstorageKeyありのstemだけを採用 | 現行helperは全stored stemを含める |
| BPMの正本 | 自動bpm、selectedBpm、表示用effective BPMを分離 | 自動推定と人間の選択を混同する |
| half/double候補の確定 | 根拠不足ならambiguityを残してneeds_review | scoreだけで片方へ決めると誤拍になる |
| tempo unit | quarter-note BPM等の基準を明示 | 6/8等でbeatの意味が曖昧になる |
| schemaVersionの型 | string semver等に統一し移行ルールを定義 | 現行number 1と提案string 1.0.0が異なる |
| audioFeatures frame長 | RMS envelopeとonset featureを別契約にする | worker 100msとPCM test 10msが混同される |
| tail frame | droppedTailSamplesかpartial frame + validSamplesかを選ぶ | sampleCountとenvelope終端の差を隠さない |
| drift閾値 | fixture校正後にconfigVersion付きで固定 | 実装前に任意のms値を保証値にしない |
| 無音区間 | gridは連続、evidenceはinterpolated | 無音で拍を削除したり観測済みに偽装しない |
| lyrics hash | Unicode/改行/encoding正規化ルールを先に決める | 同じ本文が環境差で別hashになることを避ける |
| lyricLinesの既存意味 | 既存データを保持し、新fieldへ段階移行 | 手動値を自動候補と誤認して上書きしない |
| analysis result保存先 | song current result + analysis history等を設計してから実装 | 再解析で過去結果や手動確定値を失わない |
| job succeededの意味 | job lifecycleのみを表し、機能品質と分ける | BPMや歌詞まで成功したと誤表示しない |

## 9. 受け入れテスト対応表

| 要件 | 正式契約field | 現行server状態 | 主な変更対象 | fixture / test | 合格条件 |
|---|---|---|---|---|---|
| 入力世代保護 | analysisRevision, inputAssetIds | 基本実装済み | analysis-inputs, routes, worker | upload中に旧jobを遅延完了させるrace test | 旧jobはsuperseded、song結果を変更しない |
| BPM小数 | tempo.bpm, candidates | 100ms envelope候補のみ | audio feature, rhythm-analysis | 127.35 BPM synthetic click | ±0.05 BPM目標。候補の小数値を早期丸めしない |
| 半/倍テンポ | tempo.candidates, ambiguity | 明示判定なし | rhythm-analysis | 80/160 BPM ambiguity fixture | 両候補保持、根拠不足ならbpm null/needs_review |
| beat grid | beatGrid.beats[].timeSec/sampleIndex/evidence | 等間隔候補gridのみ | rhythm-analysis, worker | 無音区間・先頭無音・auftakt | 無音中も連続し、observed/interpolatedを区別 |
| tempo map | tempoMap.segments | not_implemented | rhythm-analysis, worker | 100→120 BPM tempo change | 区間境界でbeat position連続 |
| 10秒窓 | windowValidation.windows | grid間隔集計のみ | rhythm-analysis | 23.4s、境界onset、末尾部分窓 | [0,10), [10,20), [20,23.4)、二重計上なし |
| drift | medianResidualMs, madMs, residualSlope | 未実装 | onset matching, window validation | 徐々に増えるresidual | 2窓以上の一方向driftをneeds_reviewへ |
| source consensus | onsets, sourceIds, stemConsensus | RMS平均のみ | audio feature, rhythm-analysis | mix + drums + bass + offset stem | offset補正後にsource別証拠を統合 |
| PCM diagnostics | audioFeatures diagnostics | RMS/peakのみ | audio-envelope, worker | silence, clipping, NaN, stereo phase test | 異常を検出し、品質/warningに記録 |
| job/quality分離 | job.status, quality.features | 基本方針あり | worker, API schema | succeeded + low_confidence / not_implemented | job成功でも未実装featureをsucceededにしない |
| lyrics non-destructive | lyricsRevision/hash, lyricAlignment | workerは非変更、alignmentなし | songs API, worker, lyric schema | LYRIC-01/02 | 原文差分0、手動確定timestamp変更0 |
| sections | sectionCandidates, sections | clientの段落分割候補のみ | frontend model, future worker | section candidate + manual override | 自動候補が手動確定値を上書きしない |
| frontend result | API rhythm schema + UI decoder | 直接代入で不整合 | App, music.ts, project-storage | server fixtureをdecodeするcomponent test | UIが落ちずstatus/beat/windowを正しく表示 |
| stale frontend PATCH | update revision/ownership | rhythm PATCHを許可 | songs route, App sync | worker save後に古いPATCHを送る | 古いpayloadが解析結果を上書きしない |

## 10. 今回の確認範囲・未確認事項

- GitHub上の最新master（`1fdb59b`）ファイルと指定仕様書branchの内容を読み取り確認した。`0de43b6`の後に追加されたupload接続コミットも差分を確認して反映した。
- 本レビューではリポジトリを実行環境へcheckoutしていないため、`pnpm test`、`pnpm build`、ブラウザ操作は実行していない。
- GitHub上で確認できたserver testsの内容を根拠に判定した。テスト実行結果そのものは今回再実行していない。
- 実音源を用いたBPM精度、stem同期精度、10秒driftの精度は測定していない。
- 実際のfrontend runtimeでの例外発生は実行していない。server/frontendの型・データ構造の不一致から、直接代入後の配列操作が失敗する可能性を指摘している。
- GitHub Actionsの成功状態は今回確認していない。
- SlotScopeのコード・設定・公開URLは変更していない。

## 11. 変更範囲の宣言

今回の変更対象は新規ファイル `docs/CHATGPT_REFACTOR_REVIEW.md` のみ。

以下は変更していない。

- `server/**`
- `src/**`
- `package.json`
- `pnpm-lock.yaml`
- 既存docs
- `.env*`
- SlotScope

masterへの直接push・mergeは行っていない。
