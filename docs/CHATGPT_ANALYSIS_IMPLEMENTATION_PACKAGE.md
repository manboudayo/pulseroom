# PulseRoom 解析契約・実装パッケージ

- 文書ID: `CHATGPT_ANALYSIS_IMPLEMENTATION_PACKAGE`
- 版: 1.0.0-proposal
- 作成日: 2026-12-03
- 対象: server側の音源特徴量、BPM/onset、tempo map、beat grid、10秒drift検証、複数ソース統合、歌詞・セクション非破壊
- 位置づけ: Manus実装へ渡す包括設計・受け入れパッケージ。現行APIの実装済み仕様ではない。採用前にManusがレビューし、未確定事項を決定する。
- 参照基準master: `cb9a504e805c8a57608b975fc7f31244c38c4b50`（`analyzeRhythmSources`をworkerへ接続した最新master）

## 0. この文書の読み方と結論

この文書では、次の3種類を明確に区別する。

- **現行実装**: 参照masterのコードで確認できる事実。
- **正式化を推奨する契約**: 今後のAPI・保存形式で採用する提案。
- **未実装・未確定**: コードがまだ実行していない処理、またはManusの決定が必要な項目。

### 0.1 現状の重要な結論

参照masterでは、PCMを48 kHz mono float32へデコードし、100 msごとのRMS/peak envelopeを保存できる。さらに`analyzeRhythmSources`がworkerへ接続され、envelope autocorrelationによる暫定BPM候補と一定BPMの暫定beatGridが`song.rhythm`へ保存される。結果は明示的に`low_confidence`または`insufficient_evidence`であり、最終tempo解析ではない。

ただし、以下はまだ完了していない。

1. 音源のonsetを検出して、観測イベントを拍へ対応付ける処理。
2. onset evidenceとsource consensusを使ってBPM候補を確定し、曖昧性を評価する処理。現行workerは暫定候補を保存するが確定しない。
3. ステムのoffset・品質・同一由来を考慮したコンセンサス解析。現行workerはenvelopeを同じ配列indexで単純統合する段階。
4. onset残差、drift slope、phase errorを使った10秒窓検証。
5. 機能別quality statusとneedsReviewReasonsの保存。
6. tempo map・beat gridのworker保存。
7. 自動歌詞alignment・セクション候補の生成。

特に、現在の100 ms envelopeを整数frame lagで相関するだけでは、127.35 BPM等を0.05 BPM以内で推定する精度は得られない。100 msはenergy envelopeの粗い特徴量として維持しつつ、onset・tempo推定にはより高い時間分解能の特徴量を追加すること。

### 0.2 変更してはいけない既存の原則

- 小数BPMを保持し、保存値を整数へ丸めない。
- 半テンポ・倍テンポ候補を根拠なく一方へ決め打ちしない。
- 全体ミックスを常に入力に含め、利用可能な確認済みステムを追加証拠として扱う。
- 無音・ドラムレス区間でも拍グリッドの位相を維持し、クリック用の予測拍を継続する。
- 10秒ごとの検証は診断であり、10秒ごとに拍グリッドをリセットする処理ではない。
- ユーザー歌詞・手動確定timestamp・手動セクションを自動再解析で上書きしない。
- job lifecycleと機能別解析品質を分離する。
- 解析結果を入力世代（analysisRevision / inputAssetIds）に結び付け、古いjobの結果を現行入力へ保存しない。

## 1. 参照した資料・現行実装のスナップショット

### 1.1 設計資料

次の既存資料を読み合わせた。

- `docs/CHATGPT_AUDIO_ANALYSIS_SPEC.md`（branch: `chatgpt/audio-analysis-spec`）
- `docs/CHATGPT_ACCEPTANCE_TESTS.md`（branch: `chatgpt/audio-analysis-tests`）
- `docs/CHATGPT_ANALYSIS_CONTRACT_PROPOSAL.md`（branch: `chatgpt/analysis-contract-proposal`）
- GitHub Issue #1のManusレビューコメント。特に、解析job・PCM基盤の現状と、2026-12-03の`81408db`先行実装報告。

これらのChatGPT仕様書はmasterに統合済みとは限らない。参照資料の存在を、実装済みAPIの証拠として扱わない。

### 1.2 参照masterの実装事実

| 項目 | 参照masterで確認できた状態 |
|---|---|
| worker | `server/worker.mjs`。ffprobe metadata、FFmpeg envelope抽出、envelope由来の暫定rhythm候補生成・保存まで |
| PCM | `server/audio-envelope.mjs`。FFmpeg出力を48,000 Hz、mono、float32 little-endianとして処理 |
| worker frame | workerが`frameSamples: 4800`を明示指定。48 kHzで0.1秒＝100 ms |
| helper default | `buildEnergyEnvelope/decodeAudioEnvelope`のdefaultは480 samples＝10 ms。workerの実使用値とは異なる |
| envelope | sourceごとに`assetId`、`sampleRate`、`frameSamples`、`frameSec`、`sampleCount`、`durationSec`、`envelope[]`。要素は`rms`、`peak`、`startSample` |
| 現行features version | `song.audioFeatures.version = 1`、methodは`ffmpeg-f32le-rms-peak` |
| 末尾frame | frame長に満たない端数サンプルはenvelopeに出さないが、sampleCount/durationSecには含める |
| rhythm primitives | `server/rhythm-analysis.mjs`にenvelope adapter、単純energy merge、自己相関候補、`analyzeRhythmSources`、一定BPM beat grid、10秒窓の基本集計 |
| worker接続 | `analyzeRhythmSources`がworkerへ接続済み。`song.rhythm`へ暫定結果を保存し、job resultに`rhythmCandidate: true`を返す |
| onset | 実onset抽出・onset-to-beat matchingは未実装。現行candidateはRMS envelope autocorrelation由来 |
| source merge | `mergeEnergySources`は配列index単位の重み付き平均。source offset・alignment confidence・品質・同一由来補正は未対応 |
| window validation | 現行`validateBeatWindows`はgrid上の拍数・平均intervalを集計。実onset残差、MAD、drift slopeの検証ではない |
| worker結果 | `result.metadataOnly: true`、`featureEnvelope: true`、`rhythmCandidate: true`、`pending` stagesを返す。job succeededはworker job完了を示すが、rhythm qualityはlow_confidence/insufficient_evidenceであり、BPM確定ではない |
| job lifecycle | `queued`、`running`、`succeeded`、`failed`、`superseded` |
| 入力世代 | `analysisRevision`、`inputAssetIds` snapshotと、保存直前の再検証がある |
| song lyrics/sections | `lyricsText`、`lyricLines`、`sections`はsongに存在し、PATCHでユーザー編集可能。workerは現状これらを書き換えない |
| version/hash | lyrics revision/hash、analysis result schema version、onset/tempo algorithm versionは未導入 |

Manus報告の検証結果: `81408db`時点でserver tests 42/42、`pnpm build`成功、server .mjs構文チェック成功、`git diff --check`成功。その後の`69b035a`/`cb9a504`ではrhythm worker接続とテストが追加されているため、42/42を最新masterのテスト総数として扱わない。本書作成時にテストを再実行したわけではない。

### 1.3 現行rhythm primitivesの重要な制約

1. `estimateTempoCandidates`と`analyzeRhythmSources`はenergy envelopeの自己相関候補を作り、workerから呼び出される。onset strengthやspectral fluxを抽出していない。
2. candidate scanのstepを0.01 BPMとしても、`lagFrames = round((60 / bpm) / frameSec)`で整数frameへ量子化される。frameSec=0.1の場合、近い複数BPMが同じlagを共有する。127.35 BPMは約0.47114秒周期で、100 ms envelopeでは約5 frameへ丸められ、周期分解能が粗い。
3. `mergeEnergySources`はsourceの配列indexを同じ時刻として扱い、異なるdurationは最大長へ延長する。offsetやsource clockの整列はしない。
4. `validateBeatWindows`は予測beat grid自体の平均intervalを出す。`analyzeRhythmSources`はhelper結果を`windowValidation.status = not_implemented`として返す。観測onsetとの残差・MAD・drift slopeは計算していない。
5. 現行窓処理は最終窓で`timeSec <= duration`を許す分岐がある。durationちょうどのeventを含めるテストが不足している。正式契約は全窓を半開区間に統一し、窓所属は常に`startSec <= t < endSec`とする。
6. `buildBeatGrid`は一定BPMの連続グリッド生成用で、tempoMap segment・局所tempo変化の積分には未対応。durationちょうどのbeatを含めるかも、正式契約で一貫させる必要がある。
7. `analyzeRhythmSources`はmainとselected stemsをworkerから受け取るが、現状は`{label,envelope,frameSec}`へ変換して同じindexでmergeするだけ。sourceOffsetSec、alignmentConfidence、source quality、same-origin groupingを使っていない。
8. FFmpegの`-ac 1`によりmono化するが、L/R個別診断や逆相相殺の検出を保存していない。
9. PCMサンプルは[-1,1]へclampされるが、clamp前のclipping count/rateを保持していない。NaN/Infを明示的に検出・診断する処理も不足している。

### 1.4 最新masterで追加された暫定worker接続

`analyzeRhythmSources(sources, durationSec)`がworkerから呼び出され、結果は`song.rhythm`へ保存される。sourceは`featureSources`から`{ label, envelope, frameSec }`へ変換され、mainと選択されたstemを`mergeEnergySources`へ渡す。

現行出力の特徴:

- `schemaVersion: 1`、`algorithmVersion: "envelope-autocorrelation-v1"`。
- candidateが得られれば`tempo.status: "low_confidence"`、`quality.overall: "low_confidence"`。
- `tempo.bpm`には最上位candidateが入るが、これは暫定候補であり、正式契約の「曖昧ならbpm=null」とはまだ一致しない。
- `beatGrid`はtop candidateから一定BPMで生成されるが、`observed`/ `interpolated`の証拠分類はない。
- `tempoMap.status`と`windowValidation.status`は`not_implemented`。
- 候補が得られない場合は`quality.overall`と`tempo.status`が`insufficient_evidence`。
- worker job resultには`rhythmCandidate: true`が加わった。job statusはsucceededでも、tempo featureはlow_confidenceである。
- `PENDING_STAGES`には`beat-grid`が残る一方、暫定candidate gridは保存される。Manusは「provisional candidate grid」と「final beat-grid stage」の意味を明確に区別すること。

現行追加テストは1 ms frameのsynthetic periodic envelopeでcandidateの誤差<0.2 BPMを検証している。これは127.35 BPMの正式受け入れ目標<=0.05 BPMを満たした証明ではない。またworker integration testは100 ms envelopeを用い、rhythmがlow_confidence/insufficient_evidenceでtempo statusがsucceededにならないことを確認する。

## 2. 正式な解析結果契約（提案）

### 2.1 正規のroot object

解析結果は1回の実行ごとに不変のsnapshotとして扱う。既存の`song.audioMeta`、`song.audioFeatures`、`song.rhythm`、job responseを一度に置き換えない。新しいresult objectを追加する場合は、song直下かanalysis history storeかをManusが決定する。いずれの場合もanalysisId・analysisRevision・inputAssetIdsを保持する。

推奨root fields:

| Field | Type | 意味 |
|---|---|---|
| `schemaVersion` | string | JSON構造version。例`1.0.0` |
| `analysisId` | string | 解析実行固有ID |
| `analysisRevision` | integer | songの入力世代。現行世代管理と一致 |
| `inputAssetIds` | string[] | main audioと採用した確認済みstemのsnapshot |
| `source` | object | content hash、duration、sample rate、channel情報 |
| `algorithmVersion` | string | onset/tempo推定アルゴリズムversion |
| `configVersion` | string | 閾値・窓長・feature config version |
| `createdAt` | ISO-8601 string | 解析開始/生成時刻 |
| `tempo` | object | 自動BPM候補とユーザー選択値 |
| `tempoMap` | object | 局所tempo segments |
| `onsets` | object | source別の観測onset |
| `beatGrid` | object | 連続した予測beatと観測根拠 |
| `windowValidation` | object | 10秒windowごとのdrift診断 |
| `quality` | object | 機能別status、overall、warnings |
| `lyricTranscription` | object | 将来の自動文字起こし候補。未実装なら明示status |
| `lyricAlignment` | object | ユーザー歌詞に対する自動timestamp候補 |
| `sectionDetection` | object | 自動section候補 |

### 2.2 tempo / bpm / selectedBpm

正規名と意味:

- `tempo.bpm`: 自動推定による代表BPM。自動候補が十分に一意なときだけ数値を入れる。半/倍テンポ曖昧性が解消しない場合は`null`。
- `tempo.selectedBpm`: ユーザーが明示的に選択・確定したBPM。自動推定値とは別のユーザー所有値。未選択なら`null`。
- `tempo.candidates[]`: 自動推定候補を順位・score・半/倍関係・根拠とともに保持する。
- `tempo.ambiguity`: `none`、`half_double`、`multiple_candidates`、`unknown`。
- `tempo.unit`: `quarter_bpm`。別の拍単位を使う場合はunitを明示し、単なるBPM数値だけにしない。
- `tempo.origin`: 自動値は`auto`、ユーザー確定値は`user`、外部importは`imported`。

`selectedBpm`は自動解析で上書きしてはいけない。推奨保存場所は、解析snapshotとは別のユーザー所有設定領域。既存`song.rhythm`の意味が未確認のまま流用しない。APIの読み取りDTOで`tempo.selectedBpm`として投影してよいが、解析履歴の再生成で失われないようにする。

UIで有効tempoを選ぶ規則は、ユーザー選択値が存在し有効ならselectedBpm、それ以外はstatusとambiguityを確認した上で自動bpmを使う。nullを0、120、前回値で代用しない。

### 2.3 BPMの保存精度・丸め

- JSON numberで保持し、整数化しない。
- 推定処理の内部値はIEEE-754 double相当で保持する。JSON stringifyで表現可能な値をそのまま保存し、固定桁丸めを前段で行わない。
- 受け入れ目標の0.05 BPM以内を検証するため、少なくとも小数第3位までの値を保持可能にする。より多くの桁を得た場合に切り捨てる必要はない。
- 表示は小数第2位を標準とし、必要に応じて小数第1位等へUI丸めしてよい。表示丸め値を保存値へ戻さない。
- 未確定値は`null`。0は無効値として扱う。
- 候補scoreはalgorithmVersionごとの尺度。異なるversionのscoreを無条件比較しない。

### 2.4 半テンポ・倍テンポ

候補関係は候補配列に残す。80 BPMと160 BPMの候補が拮抗し、追加証拠がない場合:

- `tempo.bpm = null`
- `tempo.selectedBpm = null`（ユーザー選択前）
- `tempo.ambiguity = "half_double"`
- `tempo.status = "low_confidence"`
- `quality.needsReviewReasons`に曖昧性理由を入れる。

ユーザーが選んだ後も候補・score・ambiguityの元記録を消さない。追加のベース/コード変化・フレーズ構造・ユーザー既知BPM等が明確に片方を支持する場合は、自動bpmを採用してよいが、根拠sourceを記録する。一般的なジャンル慣習や「曲らしいテンポ」で決めない。

### 2.5 tempoMap

- `segments[]`を音源先頭基準の秒で表す。
- 各segmentの区間は`[startSec, endSec)`。
- 必須: `id`、`startSec`、`endSec`、`startBeatPosition`、`bpmStart`、`bpmEnd`、`curve`、`confidence`、`origin`。
- `curve`: 初期実装では`constant`と`linear`。未対応のcurveを黙ってconstantへ変換しない。
- `startBeatPosition`は連続値。拍番号を整数へ無理に合わせない。
- 隣接segmentのbeatPositionは境界で連続する。
- 拍子が未確定なら`meter: null`。4/4を暗黙に設定しない。

constant segment:

`beatPosition(t) = startBeatPosition + (t - startSec) * bpm / 60`

linear segmentで`slope = (bpmEnd - bpmStart) / (endSec - startSec)`:

`beatPosition(t) = startBeatPosition + (bpmStart * dt + 0.5 * slope * dt * dt) / 60`

tempoMapの終端を音源durationより先へ延長しない。拍時刻の生成は各segmentの基準位置から直接計算し、逐次加算誤差を避ける。

### 2.6 onsets

onsetは「音源で実際に検出したイベント」であり、予測beatと同一ではない。

必須フィールド:

- `onsetId`
- `timeSec`
- `sampleIndex`
- `strength`（algorithmVersion内で定義した非負値）
- `sourceId`（main/stem asset identity）
- `band`または`featureType`（例: low/mid/high/spectral_flux）
- `sourceOffsetSec`
- `confidence`

複数bandの同一イベントを統合する場合は元onset IDを保持し、重複統合の根拠を追跡可能にする。onset検出は拍検出と区別する。8分音符、ハイハット、ボーカル子音、装飾音をすべて拍頭として扱わない。

### 2.7 beatGrid

- `beatIndex`: 0始まりの連続整数。
- `timeSec`: 音源先頭基準のdouble秒。
- `sampleIndex`: 指定sampleRate上の整数。
- `evidence`: `observed`または`interpolated`。
- `confidence`: 0〜1。
- `sourceIds`: 観測根拠となったmix/stem ID。補間拍は空配列可。
- `beatPosition`: tempoMapの連続拍位置を必要に応じて保存。

観測onsetが採用拍へ対応した場合だけ`observed`。テンポマップから予測したが対応onsetがない拍は`interpolated`。拍グリッド自体は無音でもduration全体に維持する。観測数と予測拍数を混ぜない。

### 2.8 windowValidation

窓は音源先頭を基準に10.0秒単位、半開区間とする。duration 23.4秒なら`[0,10)`、`[10,20)`、`[20,23.4)`の3窓。

必須フィールド:

- `windowSec: 10`
- `windows[].startSec`、`endSec`
- `status`: `ok` / `warning` / `needs_review` / `insufficient_evidence`
- `predictedBeatCount`
- `observedOnsetCount`
- `matchedOnsetCount`
- `interpolatedBeatCount`
- `medianResidualMs`
- `madMs`
- `residualSlopeMsPerSec`（十分な複数窓がある場合）
- `phaseErrorMs`またはmedian residualと同じ意味に統一したfield
- `needsReviewReasons[]`

`insufficient_evidence`はwindow/feature statusであり、beat evidence typeではない。無音窓はinsufficient evidenceでもbeatGridはinterpolatedのまま残す。

### 2.9 sample index・sample rate・timeSec

- sampleIndexは整数サンプル位置を正本とする。
- sampleRateはそのsampleIndexが属するsource/derived streamごとに保持する。
- `timeSec = sampleIndex / sampleRate`。
- `sampleIndex = round(timeSec * sampleRate)`は音声buffer等の整数sample境界へ変換する最終地点でのみ行う。
- 48,000 Hzでは1 sample = 20.833333... µs。
- sampleIndexはsafe integer範囲内で扱う。長尺化でJavaScript Numberの安全整数上限を超える設計が必要ならBigInt/string等を別途検討する。
- timeSecはdoubleで保持し、途中でミリ秒整数へ丸めない。JSONに併記する場合はsampleIndex/sampleRateから再現可能であること。
- 1 ms未満の内部精度を維持する。保存・演算で3桁msへ丸めない。UI表示だけ丸めてよい。
- 推定精度（例: beat ±10 ms）と表現精度（48 kHzで約20.8 µs/sample）を混同しない。

## 3. audioFeatures契約

### 3.1 versionの意味

現行`audioFeatures.version = 1`は既存payload layoutとして維持する。推定algorithm versionと混ぜない。

- `audioFeatures.version`: audioFeatures payload/schema integer version。
- `audioFeatures.method`: 生成手法。現行`ffmpeg-f32le-rms-peak`。
- analysis rootの`schemaVersion`: 解析結果全体のJSON構造version。
- `algorithmVersion`: onset/tempo/beat推定実装version。
- `configVersion`: feature設定・threshold version。

既存version 1の意味を後から10msへ読み替えない。既存version 1は各sourceの実保存値を参照してframeSecを解釈する。

### 3.2 現行version 1の確定値

- workerのtarget sampleRate: 48,000 Hz。
- workerのframeSamples: 4,800 samples。
- frameSec: 4,800 / 48,000 = 0.1 sec = 100 ms。
- decoder helperのdefault frameSamples=480は10 msだが、workerは4,800を指定している。
- envelope要素: `{ rms, peak, startSample }`。
- source: `{ assetId, sampleRate, frameSamples, frameSec, sampleCount, durationSec, envelope }`。

### 3.3 version 1からの移行

推奨は後方互換の追加である。既存version 1データを破壊的に再解釈しない。

- 既存version 1をそのまま読み取れるadapterを残す。
- 次のpayload拡張時は`version: 2`とし、frame tail・channel diagnostics・invalid sample diagnosticsを明示する。
- 旧データを読み込んだときに存在しない診断値を0と偽装せず、`null`または`not_available`とする。
- algorithm versionを上げてもaudioFeatures versionを自動で上げない。feature payload構造が変わるときだけaudioFeatures versionを上げる。
- 同じassetでもfeature configが変わった場合はmethod/configVersionを識別する。

### 3.4 frame長と特徴量解像度

100 ms envelopeは長時間音源の粗いRMS/peak推移・音量診断に使用する。高精度BPM・onset抽出の唯一の入力にしない。

推奨feature layers:

1. **coarse energy**: 現行100 ms RMS/peak。保存互換性を維持。
2. **onset layer**: hop 10 ms以下を初期候補にする。48 kHzならhopSamples <= 480。窓長・FFT設定はfeature configとして保存し、実測精度をfixtureで検証する。
3. **multi-band layer**: low/mid/high等のenergy・spectral flux。source別に保存する。
4. **raw PCM**: 必要に応じてstream処理し、全音源をメモリへ一括展開しない。

onset layerの10 msは設計初期値であり、最終窓長・hopはManusがCPU/メモリ/精度ベンチマークで確定する。少なくとも127.35 BPM fixtureの0.05 BPM目標を達成できる時間情報を保持すること。

### 3.5 frame tail

現行version 1はframeSamples未満の末尾をenvelopeへ出さないが、sampleCount/durationSecには含む。

version 2では次の両方を持つことを推奨:

- `tailSamples`: `sampleCount % frameSamples`。
- `tailPolicy`: `drop`または`partial_frame`。

`partial_frame`を採用する場合、末尾envelope要素に`validSamples`を持たせ、RMSはvalidSamplesで割る。ゼロ埋めを有効サンプルとして数えない。version 1の既存データは暗黙にpartial frameを補完しない。

### 3.6 RMS・peak・無音

- RMSは有効サンプルの二乗平均平方根。
- peakは有効サンプルの絶対値最大。
- 計算はfloat64相当のaccumulatorを使用。
- 完全無音はRMS=0/peak=0であり、解析成功とは別。
- silentRatioは定義したnoise floor以下のframe割合として計算する。noise floor値・判定方法をconfigVersionへ保存。
- 極小信号と完全無音を区別する。無音から固定BPMを生成しない。
- RMS/peakがNaN/Infinityになったframeは通常の値として保存しない。

### 3.7 clipping・NaN/Inf・stereo診断

次のdiagnosticsをsource単位で保持することを推奨:

- `clippedSampleCount`、`clippedSampleRate`、`clipThreshold`。
- `invalidSampleCount`、`nanSampleCount`、`infiniteSampleCount`。
- `silentFrameCount`、`silentRatio`、`noiseFloor`。
- `channelCount`、`channelLayout`、`downmixMethod`。
- 可能なら`channelDiagnostics[]`にchannel別RMS/peakと相関・phase cancellation warning。
- `diagnosticsStatus`: `available` / `partial` / `not_available`。

重要: clipping countはclamp前の値から計算する。clamp後の値だけでは元のover-range情報が消える。NaN/Infは解析前に検出し、sanitizeする場合も件数と方法を記録する。FFmpegのmono化だけでL/R相殺リスクを検知できたことにしない。

### 3.8 envelope抽出済みとBPM解析済みを分離

`audioFeatures`は低レベル特徴量の状態。tempo/beatの状態ではない。

- envelope extraction完了: audioFeatures payloadが保存済み。
- onset extraction完了: onsets feature statusがsucceeded。
- tempo estimation完了: tempo feature statusがsucceeded/low_confidence等。
- beat grid生成完了: beatGrid feature statusが個別に保存済み。
- window validation完了: windowValidation feature statusが個別に保存済み。

現行workerの`job.status = "succeeded"`かつ`result.metadataOnly=true`、`featureEnvelope=true`はmetadataとenvelopeの処理完了を示す。BPM・beatGrid・drift成功を示さない。UI/APIも「BPM解析完了」と表示しない。

## 4. 10秒窓・drift・quality契約

### 4.1 半開区間と境界

すべての検証窓は`[startSec, endSec)`。所属判定は厳密に`startSec <= event.timeSec && event.timeSec < endSec`。

duration=23.4秒、windowSec=10秒:

- window 0: [0.0, 10.0)
- window 1: [10.0, 20.0)
- window 2: [20.0, 23.4)

timeSec=10.0のonset/beatはwindow 1だけに含む。timeSec=20.0はwindow 2だけに含む。timeSec=23.4は音源durationの排他的終端なのでwindow 2に含めない。入力eventがdurationより後なら不正/範囲外として扱う。窓境界に許容誤差を足して二重計上しない。

### 4.2 末尾部分窓

- 末尾部分窓を必ず作る。
- durationを超えて10秒に延長しない。
- 部分窓に観測数が足りない場合もwindowを残し`insufficient_evidence`とする。
- duration=0の場合は空の窓配列とし、0長windowを作らない。
- durationがwindowSecの整数倍の場合、endSec=durationの空windowを追加しない。

### 4.3 residual・phase error・drift slope

観測onsetと予測beatの対応付けを行い、各matched pairについて:

`residualMs = (observedOnsetTimeSec - predictedBeatTimeSec) * 1000`

窓ごとに:

- medianResidualMs = residualの中央値。
- madMs = median(abs(residual - medianResidual))。
- observedOnsetCount = 実際に検出したonset数。
- matchedOnsetCount = beatへ対応付けられたonset数。
- predictedBeatCount = 窓内の予測beat数。
- interpolatedBeatCount = 観測onsetと対応しなかった予測beat数。
- phaseErrorMs = medianResidualMsと同じ定義を使う。別のphase metricを導入するなら名称と式を分ける。

窓ごとのmedianResidualMsをwindow center timeへ回帰し、複数窓での傾きを`residualSlopeMsPerSec`として出す。符号規約を固定する（observed - predicted）。傾きはtempo mismatchの診断であり、窓ごとにphaseを補正する指示ではない。

### 4.4 初期quality閾値

既存仕様・受け入れテストの初期目標を引き継ぐ:

| 判定 | 初期基準 |
|---|---|
| `ok` | 十分なmatched onsetがあり、\|medianResidualMs\| < 20 ms かつ madMs < 20 ms |
| `warning` | \|medianResidualMs\|が20〜50 ms、またはmadMsが20〜40 ms |
| `needs_review` | \|medianResidualMs\| > 50 ms、madMs > 40 ms、半/倍tempo曖昧性、source phase不一致、または複数windowで同方向のdrift |
| `insufficient_evidence` | onset対応数が不足、窓が無音、または観測証拠の信頼性が低い |

境界値20/50/40 msを含む場合の比較演算子をunit testで固定する。初期仕様の「20〜50」「>50」等を曖昧に実装しない。

最小matchedOnsetCountとresidualSlopeの数値閾値は既存資料で固定されていない。Manusは合成fixtureと実音源fixtureを用いて決める。校正前に任意の数値を本番の確定閾値として採用しない。初期リリースではslopeを記録し、少なくとも2つ以上の連続windowで同方向に増える残差、かつ末尾残差50 ms超の制御fixtureでneeds_reviewになることを受け入れ条件にする。

### 4.5 job lifecycleとfeature status

現行job statusは維持する:

- `queued`
- `running`
- `succeeded`
- `failed`
- `superseded`

feature statusは別に持つ:

- `pending`
- `running`
- `succeeded`
- `low_confidence`
- `needs_review`
- `insufficient_evidence`
- `failed`
- `skipped`
- `not_implemented`

overall qualityの推奨語彙:

- `succeeded`: 必須解析機能が成功し、重大なreview reasonがない。
- `low_confidence`: 結果は存在するが信頼度不足。
- `needs_review`: ユーザー確認が必要。
- `partial`: 一部機能のみ成功し、他機能はnot_implemented/skipped等。
- `failed`: 必須処理が失敗し利用可能結果がない。

job succeededとquality overall succeededは同義ではない。jobがmetadata/envelopeだけを完了した場合、jobはsucceededでもtempo/beatGridはnot_implementedまたはpending、overallはpartialとする。

### 4.6 完全なJSON例

以下は将来の解析結果契約例。すべて構文上有効なJSONであり、現行APIの実レスポンスではない。

```json
{
  "schemaVersion": "1.0.0",
  "analysisId": "analysis-20261203-0001",
  "analysisRevision": 4,
  "inputAssetIds": ["asset-main-01", "asset-drums-01", "asset-bass-01"],
  "source": {
    "durationSec": 60.0,
    "sampleRate": 48000,
    "channels": 2,
    "contentHash": "sha256:0123456789abcdef"
  },
  "algorithmVersion": "rhythm-0.2.0",
  "configVersion": "rhythm-config-1",
  "createdAt": "2026-12-03T09:00:00.000Z",
  "tempo": {
    "status": "succeeded",
    "unit": "quarter_bpm",
    "bpm": 127.35,
    "selectedBpm": null,
    "ambiguity": "none",
    "origin": "auto",
    "confidence": 0.96,
    "candidates": [
      {
        "bpm": 127.35,
        "rank": 1,
        "score": 0.96,
        "relation": "base",
        "sourceIds": ["asset-main-01", "asset-drums-01", "asset-bass-01"]
      },
      {
        "bpm": 63.675,
        "rank": 2,
        "score": 0.41,
        "relation": "half",
        "sourceIds": ["asset-main-01", "asset-bass-01"]
      },
      {
        "bpm": 254.7,
        "rank": 3,
        "score": 0.22,
        "relation": "double",
        "sourceIds": ["asset-main-01", "asset-drums-01"]
      }
    ]
  },
  "tempoMap": {
    "status": "succeeded",
    "timeBase": "audio_start",
    "segments": [
      {
        "id": "tempo-segment-001",
        "startSec": 0.0,
        "endSec": 60.0,
        "startBeatPosition": 0.0,
        "bpmStart": 127.35,
        "bpmEnd": 127.35,
        "curve": "constant",
        "confidence": 0.96,
        "origin": "auto"
      }
    ]
  },
  "onsets": {
    "status": "succeeded",
    "timeBase": "audio_start",
    "sampleRate": 48000,
    "items": [
      {
        "onsetId": "onset-000001",
        "timeSec": 0.0,
        "sampleIndex": 0,
        "strength": 0.93,
        "featureType": "spectral_flux",
        "band": "low",
        "sourceId": "asset-drums-01",
        "sourceOffsetSec": 0.0,
        "confidence": 0.95
      },
      {
        "onsetId": "onset-000002",
        "timeSec": 0.4711458333333333,
        "sampleIndex": 22615,
        "strength": 0.91,
        "featureType": "spectral_flux",
        "band": "low",
        "sourceId": "asset-main-01",
        "sourceOffsetSec": 0.0,
        "confidence": 0.94
      }
    ]
  },
  "beatGrid": {
    "status": "succeeded",
    "timeBase": "audio_start",
    "sampleRate": 48000,
    "beats": [
      {
        "beatIndex": 0,
        "beatPosition": 0.0,
        "timeSec": 0.0,
        "sampleIndex": 0,
        "evidence": "observed",
        "confidence": 0.95,
        "sourceIds": ["asset-drums-01"]
      },
      {
        "beatIndex": 1,
        "beatPosition": 1.0,
        "timeSec": 0.4711458333333333,
        "sampleIndex": 22615,
        "evidence": "observed",
        "confidence": 0.94,
        "sourceIds": ["asset-main-01"]
      },
      {
        "beatIndex": 2,
        "beatPosition": 2.0,
        "timeSec": 0.9422916666666666,
        "sampleIndex": 45230,
        "evidence": "interpolated",
        "confidence": 0.82,
        "sourceIds": []
      }
    ]
  },
  "windowValidation": {
    "status": "succeeded",
    "windowSec": 10.0,
    "windows": [
      {
        "startSec": 0.0,
        "endSec": 10.0,
        "status": "ok",
        "predictedBeatCount": 22,
        "observedOnsetCount": 21,
        "matchedOnsetCount": 21,
        "interpolatedBeatCount": 1,
        "medianResidualMs": 2.1,
        "madMs": 3.2,
        "residualSlopeMsPerSec": 0.02,
        "needsReviewReasons": []
      },
      {
        "startSec": 10.0,
        "endSec": 20.0,
        "status": "ok",
        "predictedBeatCount": 21,
        "observedOnsetCount": 20,
        "matchedOnsetCount": 20,
        "interpolatedBeatCount": 1,
        "medianResidualMs": 2.4,
        "madMs": 3.5,
        "residualSlopeMsPerSec": 0.02,
        "needsReviewReasons": []
      },
      {
        "startSec": 20.0,
        "endSec": 23.4,
        "status": "insufficient_evidence",
        "predictedBeatCount": 7,
        "observedOnsetCount": 1,
        "matchedOnsetCount": 1,
        "interpolatedBeatCount": 6,
        "medianResidualMs": null,
        "madMs": null,
        "residualSlopeMsPerSec": null,
        "needsReviewReasons": ["too_few_matched_onsets"]
      }
    ]
  },
  "quality": {
    "overall": "partial",
    "features": {
      "audioFeatures": "succeeded",
      "onsets": "succeeded",
      "tempo": "succeeded",
      "tempoMap": "succeeded",
      "beatGrid": "succeeded",
      "windowValidation": "succeeded",
      "stemConsensus": "succeeded",
      "lyricTranscription": "not_implemented",
      "lyricAlignment": "not_implemented",
      "sectionDetection": "not_implemented"
    },
    "warnings": [],
    "needsReviewReasons": []
  },
  "lyricTranscription": {
    "status": "not_implemented",
    "candidates": []
  },
  "lyricAlignment": {
    "status": "not_implemented",
    "sourceLyricsRevision": null,
    "sourceLyricsHash": null,
    "algorithmVersion": null,
    "candidates": []
  },
  "sectionDetection": {
    "status": "not_implemented",
    "sourceLyricsRevision": null,
    "candidates": []
  }
}
```

この例のsampleIndexは`round(timeSec * 48000)`の結果。保存時のtimeSecはsampleIndex/sampleRateと整合させること。上の小数時刻はJSONの読みやすさのために示した値で、音源からの推定精度を保証するものではない。

### 4.7 曖昧性を残すJSON例

```json
{
  "tempo": {
    "status": "low_confidence",
    "unit": "quarter_bpm",
    "bpm": null,
    "selectedBpm": null,
    "ambiguity": "half_double",
    "origin": "auto",
    "confidence": 0.51,
    "candidates": [
      {
        "bpm": 80.0,
        "rank": 1,
        "score": 0.91,
        "relation": "base",
        "sourceIds": ["asset-main-01", "asset-drums-01"]
      },
      {
        "bpm": 160.0,
        "rank": 2,
        "score": 0.89,
        "relation": "double",
        "sourceIds": ["asset-main-01", "asset-drums-01"]
      }
    ]
  },
  "quality": {
    "overall": "needs_review",
    "features": {
      "tempo": "low_confidence",
      "beatGrid": "low_confidence",
      "windowValidation": "pending"
    },
    "warnings": ["tempo_half_double_ambiguity"],
    "needsReviewReasons": ["tempo_candidate_scores_close"]
  }
}
```

## 5. 歌詞・セクション非破壊契約

### 5.1 既存フィールドの保護

現行songには`lyricsText`、`lyricLines`、`sections`が存在し、PATCHで更新可能。現行の正確な業務意味を確認せず、既存配列を自動解析用へ流用しない。

- `lyricsText`: ユーザー原文の正本。改行・空白・句読点・大文字小文字・反復表記を保持する。
- `lyricLines`: 現行のユーザー編集/手動確定データとして扱い、自動workerから書き換えない。
- `sections`: 現行の手動/ユーザー管理データとして扱い、自動候補で置換しない。
- 自動文字起こし候補、自動alignment候補、自動section候補は別namespaceに保存する。

### 5.2 lyrics revision/hash

歌詞本文が変更されたときだけlyricsRevisionを増加させる。本文hashはUTF-8の正確な文字列に対して計算し、正規化・trim・改行変換を勝手に行わない。

推奨metadata:

- `lyricsRevision`: songごとの単調増加integer。
- `lyricsHash`: `sha256:<hex>`。hash方式を明記。
- alignment作成時の`sourceLyricsRevision`と`sourceLyricsHash`を必ず記録。

既存PATCH routeにrevision/hash更新を追加する場合、更新対象はlyricsTextの変更時のみ。lyricLinesだけのtimestamp編集でlyricsText revisionを変えるかどうかはManusが既存 semanticsを確認して決定する。

### 5.3 自動文字起こしとalignment

自動文字起こし候補は`lyricTranscription.candidates[]`へ保存し、ユーザー原文へ自動反映しない。自動alignmentは、ユーザー原文の行/語句とtimestamp候補の関係を表す。

候補の最低限:

- `candidateId`
- `sourceLyricsRevision`
- `sourceLyricsHash`
- `algorithmVersion`
- `lineIndex`または安定したline ID
- `textSnapshot`（候補作成時の参照テキスト。正本ではない）
- `startSec`、`endSec`
- `confidence`
- `status`: candidate / accepted / rejected / stale等の明確な状態

ユーザーが候補を採用した場合だけ明示操作で手動確定値へ反映する。手動確定値には`origin: "user"`とrevisionを記録する。再解析で手動確定値を変更・削除しない。

### 5.4 歌詞のstale判定

lyricsTextが更新され、revision/hashが一致しなくなったalignment候補は`stale`として表示し、現行本文へ自動適用しない。旧候補は監査用に保持してよいが、現在の歌詞タイムラインへ混在させない。

### 5.5 セクション候補

自動section detectionは別の`sectionDetection.candidates[]`へ保存する。手動確定済みsectionのID・境界・名前・順序を自動解析で上書きしない。自動候補と手動sectionが競合する場合は差分を提示し、ユーザーが採用したときだけ明示的に反映する。

## 6. Manusのserver実装順序と依存関係

以下は実装依存順。各段階で単体テストとintegration testを通し、未接続の機能をsucceededと報告しない。

| 順序 | 段階 | 主な変更対象（server/**） | 依存関係 | 完了条件 |
|---:|---|---|---|---|
| 1 | schema/versionと保存契約 | 新規analysis result schema/helper、store/route DTO、worker result | 現行song/job/analysisRevision | schemaVersion・algorithmVersion・configVersion・analysisId・inputAssetIdsが保存される。既存fieldsを壊さない |
| 2 | audioFeatures versioning/diagnostics | audio-envelope、worker、unit tests | 1 | v1読み取り維持、v2 tail/diagnostics、RMS/peak/NaN/clipping/stereo状態を明示 |
| 3 | 高分解能feature/onset抽出 | 新規onset feature module、audio decode/feature pipeline | 2 | 10ms以下を初期目標にhopを定義、spectral flux等を抽出。100ms envelopeは粗いenergy用に保持 |
| 4 | source alignment/quality | source metadata・alignment helper | 3 | sourceOffsetSec、alignmentConfidence、quality、content hash、same-origin groupを管理 |
| 5 | 複数ソース統合 | rhythm-analysis / consensus module | 4 | main mixを必須、available confirmed stemsを追加。offset補正・quality weight・同一由来重み正規化を実施 |
| 6 | BPM candidates/half-double | tempo estimation module | 3,5 | fractional BPM candidates、score、phase、half/double relation、ambiguityを出す。曖昧ならbpm=null |
| 7 | tempoMap | tempo map fitter | 6 | constant/linear segment、startBeatPosition、境界位相連続性 |
| 8 | continuous beatGrid | beat-grid generator | 7 | duration全体に拍を生成。無音中もphaseを維持し、observed/interpolatedを区別 |
| 9 | 10s window validation | window validation module | 3,7,8 | 実onsetとのmatching、median residual、MAD、slope、末尾partial window、半開区間 |
| 10 | quality aggregation | quality module、worker result/API | 1〜9 | job statusとfeature statusを分離。not_implemented/low_confidence/needs_review/failed/skippedを返す |
| 11 | worker commit・履歴 | worker、analysis input guard、store | 1〜10 | analysisRevision/inputAssetIds一致時だけsnapshot保存。旧結果は履歴化またはsuperseded扱い |
| 12 | lyrics/section candidates | 新規candidate module、lyrics routes/store | 1,11 | revision/hash、transcription/alignment/section candidates。手動値を変更しない |
| 13 | click scheduling | 将来のaudio playback/client integrationとserver tempo data | 7,8 | beatGridから同一波形・同一gainでクリック生成。10分累積誤差±1 output sample以内を検証 |
| 14 | realtime follow | 将来機能 | 3〜13 | live onset追従はoffline tempo mapと分離し、latency/clock drift/uncertaintyを別管理 |

### 6.1 各段階で守るべき実装上のポイント

- 解析結果をsong直下へ置くかanalysis history storeへ置くかは、履歴・サイズ・既存store形式を確認してから決定する。
- workerは1つの解析結果を最後まで作り、入力世代再検証の後にのみcurrent result pointerを更新する。
- 途中のfeatureを保存する場合はanalysisId単位にし、別jobの途中データと混ぜない。
- 同じ入力のjob再利用では、analysisRevisionだけでなくalgorithmVersion/configVersionもcache identityへ含める。
- workerの`succeeded`は「job内で実装された全ステージが正常終了」の意味。未実装stageを飛ばした場合はfeature statusをnot_implementedとし、overall qualityをpartialにする。
- 解析失敗・low confidenceでも診断を残す。失敗した結果を成功データとしてcurrentへ昇格しない。

### 6.2 将来のクリック・リアルタイム追従

クリックはbeatGrid/tempoMapを消費する再生側機能。serverのBPM推定成功だけでクリック再生が完成したことにしない。

- 全拍で同一PCM waveform、同一gain。強拍アクセントなし。
- targetSampleは`round(targetTimeSec * outputSampleRate)`。逐次加算で長時間driftを増やさない。
- outputLatencyは実測・API取得できた場合のみ補正。未知ならunknown。
- 10分、127.35 BPMで内部target sampleと理論値の差±1 sample以内。
- realtime followはoffline beatGridを破壊せず、live estimate/latencyを別レイヤーにする。

## 7. 受け入れテスト対応表

以下は既存`CHATGPT_ACCEPTANCE_TESTS.md`の主要テストIDを現行実装と接続するための表。現行serverの状態は参照master`cb9a504`で確認できた範囲。`81408db`時点の42/42報告は最新masterのテスト総数ではなく、未実装機能の合格を意味しない。

| 要件 / test ID | 正式契約field | 現行server状態 | 実装変更対象 | fixture / test方法 | 合格条件 |
|---|---|---|---|---|---|
| PCM-01 48kHz float32 RMS/peak | audioFeatures.sources[].sampleRate/frameSamples/frameSec/sampleCount/envelope[].rms/peak/startSample | PCM decode/envelopeあり。workerは100ms frame | audio-envelope.mjs、worker、unit tests | 48kHz mono 1秒既知PCM、480 sample frame | sampleCount=48000、100 frames、frameSec=0.01、RMS/peak誤差<=1e-6、sampleIndex完全一致 |
| PCM-02 44.1→48kHz | source.sampleRate/durationSec/sampleCount | FFmpeg resampleあり。fixtureのduration検証は別途必要 | audio-envelope.mjs、integration tests | 44.1kHz 1kHz sine 10秒 | output 48kHz mono、duration誤差<=約43.5µsを初期目標 |
| PCM-03 stereo/phase cancellation | channelDiagnostics/downmixMethod/quality.warnings | worker decodeはmono化。L/R診断なし | decoder、feature schema v2 | 同相440Hzと逆相440Hz | 逆相mono相殺を無音入力と誤判定しない。未対応中はdiagnostics partial/not_available |
| PCM-04 silence/tiny signal | silentRatio/noiseFloor/tempo.status/quality | RMS/peakのみ。silence qualityなし | feature diagnostics、quality | 10秒zero PCM、peak 1e-7 sine | 無音からBPMを捏造しない。tiny signalを無条件にzero扱いしない |
| PCM-05 clipping/NaN/Inf | clippedSampleCount/rate、invalidSampleCount、warnings | clampあり。clamp前診断・NaN validationなし | decoder、diagnostics、tests | ±1.2、NaN、Inf、byteLength不整合 | NaNが成功JSONへ伝播しない。clippingを記録。invalid PCMを成功扱いしない |
| PCM-06 resource/FFmpeg failure | job.status/error/retryable | workerのtimeout/limit/error handlingあり | worker、decoder tests | fake ffmpeg、超過duration、missing binary | 機械可読error、子process停止、partial resultを成功保存しない |
| TEMPO-01 127.35 BPM | tempo.bpm/candidates、onsets、beatGrid | worker接続済みの暫定candidateあり。onset未接続、100ms lag量子化では精度不足。最新unit testは1ms frameの純粋関数fixtureで0.2 BPM未満を確認するだけ | onset module、tempo estimator、worker | 48kHz 60秒合成click、127.35 BPM | BPM誤差<=0.05、95%以上beatが±10ms、127.35を丸めない |
| TEMPO-02 half/double | tempo.candidates[].relation、ambiguity、selectedBpm、status | half/double classification未接続 | tempo candidate ranker、quality | 80 BPM kick + 160 BPM hats | 両候補保持。score差が曖昧性閾値内ならselectedBpm=null、needs review |
| GRID-01 silent gap | tempoMap、beatGrid[].evidence | 暫定beatGridはworkerから`song.rhythm`へ保存されるが、一定BPM candidate由来。tempoMapなし、observed/interpolated分類なし | tempoMap/grid builder、worker | 100 BPM、60秒、20〜30秒無音 | gap内拍欠落0、理論時刻±1ms、interpolated表示、phase resetなし |
| GRID-02 tempo change | tempoMap.segments/startBeatPosition、beatGrid | segment tempo map未実装 | tempo map fitter/grid builder | 0〜20秒100 BPM、以降120 BPM | boundary phase差<=1ms、change time±100ms初期目標、二重拍/欠落なし |
| GRID-03 leading silence/upbeat | tempo.phase/candidates、beatGrid | phase candidate not implemented | phase estimator | 先頭2秒無音＋裏拍開始 | first onsetをbeat 0に固定しない。source timebase維持 |
| DRIFT-01 stable 10s windows | windowValidation.windows[].medianResidualMs/madMs/status | helperは予測beat数/平均intervalを出すだけ。windowValidation statusはnot_implemented、onset residualなし | onset matcher、window validator | 127.35 BPM 60秒 | 各窓を出力、median abs<20ms、MAD<20ms、phase resetなし |
| DRIFT-02 progressive drift | residualSlopeMsPerSec/needsReviewReasons | drift regressionなし | window validator、quality | 最初0ms、末尾+80msとなる制御fixture | 末尾>50msかつ連続driftでneeds_review。slope符号unit test |
| DRIFT-03 missing vs silence | predictedBeatCount/observedOnsetCount/interpolatedBeatCount/status | 観測数・品質状態なし | window validator、quality | 1拍onset欠落、10秒無音、曖昧onset | 欠落をobservedにしない。無音窓insufficient_evidence、曲全体failedにしない |
| DRIFT-04 boundary/tail | windows[].startSec/endSec | half-openの基礎あり。end==duration inclusive分岐を修正要確認 | validateBeatWindows、tests | duration=23.4秒、event at 10/20秒 | [0,10),[10,20),[20,23.4)。境界二重計上0、末尾を省略しない |
| STEM-01 multi-source agreement | onsets[].sourceId、sourceOffsetSec、consensus | workerはmain+confirmed stemsを候補関数へ渡すが、mergeEnergySourcesは単純index average。offset/quality/same-origin consensusなし | consensus module | mix+drums+bass+guitar+vocal same tempo | BPM安定、same-origin stemを独立証拠として過剰加算しない |
| STEM-02 disagreement/quality | source quality、alignmentConfidence、warnings | source quality weightingなし | source alignment/consensus | mix/drums 120 BPM、低quality bass mismatch | 低quality sourceの重みを下げ、不一致warning/review |
| STEM-03 offset | sourceOffsetSec、alignmentConfidence | duration/sample rate差warningあり。offset推定なし | stem aligner | bass +120ms offset | offset誤差<=5ms初期目標、confidence保存 |
| CLICK-01 identical click | click config/waveform/gain | click playback未実装 | playback/client audio module | 120 BPM 2分 | 全拍同じPCM、gain、RMS/peak。buffer完全一致 |
| CLICK-02 10min precision | beatGrid.timeSec、targetSample | playback未実装 | click scheduler | 127.35 BPM 10分 48kHz | target sample誤差±1 sample、累積driftなし |
| CLICK-03 unknown latency | outputLatency/status | playback未実装 | playback runtime | latency取得不可環境 | 推測補正しない。latency unknown |
| LYRIC-01 text immutable | lyricsText、lyricsRevision/hash、lyricAlignment | lyrics fieldsあり。workerは現在未変更。revision/hashなし | songs route/store、alignment module | 日本語/英語/改行/句読点本文 | lyricsText差分0文字。candidateを別保存 |
| LYRIC-02 manual timestamps | lyricLines、alignment candidates | lyricLines PATCHable。candidate分離なし | store/route/alignment | 手動timestamp後に別algorithmVersionで再解析 | 手動timestamp変更0。新候補を別保存 |
| STATE-01 success | job.status、quality.features | job lifecycleあり。feature status未整備 | worker、quality aggregator | 明瞭な合成音源 | 実行済み機能だけsucceeded。他機能はnot_implemented等 |
| STATE-02 low confidence | tempo.status、quality.overall/reasons | 未接続 | tempo/quality modules | half-double、長い無音、low quality stem | candidatesとreasonを保持。自動確定しない |
| STATE-03 failed | job.status/error/retryable | job failure/retryあり | worker integration tests | corrupt audio、ffmpeg failure、timeout | failed/error code、retryable/fatalを区別。partial resultを確定しない |
| STATE-04 not implemented | quality.features.* | rhythm objectに一部`not_implemented` statusあり。PENDING_STAGESと暫定beatGrid statusの対応整理が必要。正式feature-level quality aggregationなし | worker result/API | BPM実装済み・lyrics未実装fixture | lyrics/sectionsはnot_implemented。空配列だけで表さない |
| STATE-05 retry/race | analysisRevision/inputAssetIds/analysisId | 世代管理・古いjob無効化あり | worker、analysis history | input replacement while job running、retry | 古い結果がcurrent resultを上書きしない |
| FIXTURE-01 success + lyrics pending | root schema、tempo、quality | 契約未接続 | schema tests/API tests | 有効BPMとlyrics not_implemented | JSON schema valid、job/feature states independent |
| FIXTURE-02 half/double | tempo candidates/ambiguity | 未接続 | tempo tests | 80/160 ambiguous | selectedBpm null、both candidates present |
| FIXTURE-03 decode failure | job error/quality | error pathあり | worker integration | corrupt/missing file | failed code and no successful analysis snapshot |
| FIXTURE-04 interpolated silence | beatGrid evidence/window status | grid primitive only | grid/window tests | silent window fixture | interpolated beats + insufficient_evidence window |

### 7.1 数値基準まとめ

| 項目 | 初期受け入れ基準 |
|---|---:|
| BPM合成fixture | 絶対誤差 <= 0.05 BPM |
| beat timing合成fixture | 95%以上が正解±10 ms以内 |
| silent gap interpolation | 理論beat time ±1 ms以内、欠落0 |
| tempo change boundary | 位相差 <=1 ms相当 |
| tempo change location | 正解±100 ms以内を初期目標 |
| window stable residual | abs(medianResidual) <20 ms |
| window stable MAD | <20 ms |
| warning range | median residual 20〜50 ms、またはMAD 20〜40 ms |
| needs_review | median residual >50 ms、MAD >40 ms、または複数window drift等 |
| stem offset synthetic | ±5 ms以内を初期目標 |
| click buffer identity | 同一bufferはsample単位完全一致 |
| click scheduler | target sample ±1 sample |
| lyric source text mutation | 0文字 |
| PCM RMS/peak | 絶対誤差1e-6以内を目標 |
| PCM timestamp derivation | sampleIndex/sampleRateから1e-9秒以内に再現 |
| 48kHz one sample | 約20.833333 µs |
| onset feature hop | 10 ms以下を初期候補（要benchmark） |
| coarse envelope | 100 ms（既存worker version 1） |

### 7.2 テスト階層

- Unit: envelope, onset, tempo candidate, tempo map, beat grid, residual stats, window assignment.
- Integration: FFmpeg decode → feature extraction → onset/tempo → result JSON → store.
- Regression: fixture hash、algorithmVersion、configVersion、expected output。
- Manual review: 生ドラム、ドラムレス、ベース/ピアノ主体、パッド主体、テンポ揺れ、ブレイク、アウフタクト、複数stem実音源。
- 合成fixture合格を実音源全般の精度保証と表現しない。実音源は中央値・p95誤差、ジャンル、除外条件を報告する。

## 8. Manusが勝手に決めてはいけない曖昧事項・危険な実装

以下は実装前にIssueで決定し、決定理由を残す。推奨案は一つずつ示す。

| # | 曖昧点・危険 | 推奨案 | 決定が必要な理由 |
|---:|---|---|---|
| 1 | analysis resultをsong直下かhistory storeか | analysisId単位のimmutable historyを正本にし、songにはcurrentAnalysisIdのみを参照させる案を優先 | 再解析で過去結果を消さず、履歴・監査を可能にする |
| 2 | tempo.bpmの意味 | ambiguityが許容閾値内で解消した場合のみ代表BPMを数値化。それ以外null | 最上位候補と確定値の混同防止 |
| 3 | selectedBpmの保存先 | analysis snapshotと分離したuser-owned preferenceに保存し、API DTOでtempo.selectedBpmとして投影 | 再解析でユーザー選択を失わない |
| 4 | BPM unit | quarter-note BPMを標準とし、異なるbeat unitはunit fieldで明示 | 6/8等でBPMの基準を誤解しない |
| 5 | BPMの丸め | 保存・演算はdoubleを維持、UIだけ小数第2位表示 | 127.35等の値を破壊しない |
| 6 | 候補scoreの尺度 | algorithmVersion/configVersion内でのみ比較可能なscoreとして扱う | version間で数値を比較しない |
| 7 | half/double曖昧性 | 両候補を保存し、閾値内で拮抗ならbpm=null、needs_review | 候補を根拠なく選ばない |
| 8 | 100ms envelopeをBPM解析に流用 | coarse energy専用とし、onset用に10ms以下hopのfeatureを追加 | integer lag quantizationで高精度tempoを達成できない |
| 9 | source mergeをindex平均だけで完了扱い | sourceOffset補正・quality/alignment weight・same-origin groupingを実装 | 時刻ずれ・重複証拠・低品質stemの誤影響を防ぐ |
| 10 | 全sourceを等重みとする | main mixを必須、各sourceのquality/availability/alignmentを使い、同一由来群のweight上限を設定 | stem数が増えただけで同じ音源の証拠を過剰加算しない |
| 11 | stereo mono化 | 元channel metadataを保持し、mono特徴量に加えて相殺診断を行う | 逆相monoが無音に見える危険 |
| 12 | clipping検出タイミング | clamp前にcount/rateを測定し、その後必要ならclamp | clamp後では元のclip情報が失われる |
| 13 | NaN/Inf | 明示検出し、sanitize時はcountとwarningを保存。silentと混同しない | NaNを成功JSONへ伝播させない |
| 14 | tail frame | v1は現状解釈維持。v2でtailSamples/tailPolicy/validSamplesを明示 | 既存保存値を誤読しない |
| 15 | beatGridの終端 | beat timeは音源内の0 <= t < durationを標準とし、durationちょうどのeventは除外 | 半開区間との整合性 |
| 16 | 10秒window境界 | 全windowを[start,end)、境界eventは次windowのみ | 二重計上防止 |
| 17 | 無音窓 | window status=insufficient_evidenceでもbeatGridはinterpolatedで継続 | クリック継続と観測根拠の区別 |
| 18 | 10秒ごとのphase reset | 禁止。全曲共通の連続beat phaseを維持し、windowは診断だけ | driftを隠さない |
| 19 | minimum matched onset count | fixtureで校正し、configVersionに記録。未決定値を黙って固定しない | 曲ジャンル・window長で必要観測数が変わる |
| 20 | residual slope閾値 | 初期はslopeを診断出力。制御fixtureのmulti-window driftでneeds_reviewを検証し、実音源校正後に数値閾値を決める | 現行資料に確定slope thresholdがない |
| 21 | quality overallの集約 | feature statusごとの理由を保持し、未実装があればoverall partial | job succeededが全機能成功に見えるのを防ぐ |
| 22 | not_implemented / skipped / failed | 別状態として維持 | 未実装を障害・成功へ偽装しない |
| 23 | lyricsTextのrevision/hash | 本文変更時だけrevision増加。正確な原文bytes/stringをhashし、normalizeしない | 改行・空白・句読点を壊さない |
| 24 | lyricLinesの意味 | 現行用途を調査するまでユーザー管理データとして保護 | 手動timestampを誤って自動候補へ置換しない |
| 25 | alignment candidateの採用 | 明示的なuser actionのみでmanual確定領域へコピー | 自動解析がユーザー編集を上書きしない |
| 26 | sectionsの自動候補 | 現行sectionsとは別fieldへ保存 | 手動sectionを保護 |
| 27 | 再解析のcache key | inputAssetIds/revision + algorithmVersion + configVersion + relevant lyric revision | 古いalgorithm/config結果を誤再利用しない |
| 28 | worker成功の意味 | job lifecycleとfeature qualityを分離し、実行したstageだけstatus=succeeded | metadata/envelopeだけでBPM完了と表示しない |
| 29 | analysis result commit | 世代・asset IDsをcommit直前に再検証し、snapshot単位でatomicにcurrent pointerを更新 | 古いjobが最新結果を上書きしない |
| 30 | 実音源の性能表示 | 合成・実音源benchmarkを別表示し、実音源中央値/p95を公開 | 合成fixtureだけで高精度を保証しない |

## 9. 実装開始前にManusがIssueで回答する項目

次の項目は実装者判断だけで進めず、採用案をIssue #1へ短く記録する。

1. Analysis result storage: immutable history + current pointerを採用するか。
2. selectedBpm persistence: song user preferenceの保存先とAPI DTO。
3. audioFeatures v2: tail frameをdrop+tailSamplesにするかpartial frameにするか。推奨はv2でtailSamplesとtailPolicyを明示し、partial frame採用時はvalidSamplesを持つ。
4. onset feature: 10ms以下hopの採用設定、window size、multi-band featureのCPU/メモリ上限。
5. source alignment: offset推定方法、同一由来stem group、main mix最低weight。
6. tempo confidence: half/double ambiguity thresholdとscore calibration。
7. drift validation: minimum matched onset count、residual boundary演算子、slope閾値。
8. lyrics semantics: lyricLines/sectionsの現在の意味とmanual source-of-truth。
9. current API compatibility: analysis resultをどのGET responseへ追加するか。既存fieldsの削除・renameは禁止。

## 10. リリースゲート

### Gate A: PCM/features

- PCM-01〜06を通過。
- version 1読み取り互換。
- v2 tail/clipping/NaN/stereo diagnosticsが明示される。
- coarse 100ms envelopeとonset featureを区別する。

### Gate B: BPM/grid

- TEMPO-01/02、GRID-01〜03を通過。
- BPM候補と曖昧性を返す。
- beatGridは無音中も連続。
- tempoMap境界のphaseが連続。
- workerで実音源解析し、結果を保存・取得できる。

### Gate C: drift/quality

- DRIFT-01〜04を通過。
- 実onset残差、MAD、slope、window statusを保存。
- job succeededとfeature statusを分離。
- insufficient_evidenceの無音窓を曲全体failedへ拡大しない。

### Gate D: non-destructive user data

- LYRIC-01/02を通過。
- lyricsText差分0。
- lyricLines/sectionsのmanual values差分0。
- 自動候補の採用はユーザー操作だけ。

### Gate E: playback readiness

- CLICK-01〜03を通過。
- beatGridのsample schedulingが10分でも±1 sample以内。
- latency unknownを正直に表示。
- 実機再生確認はunit testと別に実施。

### Gate F: release and production

- 合成fixture・実音源fixtureの結果を分けて報告。
- API・UIが未実装機能を完了表示しない。
- 認証・asset access・analysis historyの所有権を確認。
- 削除時のoriginal/stem/cache/analysis historyの扱いを確認。
- production envでsecret・upload limit・worker restart・retry・observabilityを確認。

## 11. 変更範囲・作業上の注意

本書は新規設計文書であり、実装コードを変更しない。実装担当はManusである。

この文書作成タスクの変更対象は新規ファイル`docs/CHATGPT_ANALYSIS_IMPLEMENTATION_PACKAGE.md`のみ。既存docs、`server/**`、`src/**`、`package.json`、`pnpm-lock.yaml`、`.env*`、SlotScopeを変更しない。masterへ直接push/mergeしない。

本書のJSONは提案契約例であり、採用前にManusが既存API/storeとの互換性を確認する。採用されていない提案を、実装済み機能として説明しない。
