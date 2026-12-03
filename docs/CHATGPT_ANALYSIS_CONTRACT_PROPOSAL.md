# PulseRoom 解析データ契約 提案

- 文書ID: `CHATGPT_ANALYSIS_CONTRACT_PROPOSAL`
- 版: 0.1.0-proposal
- 作成日: 2026-12-03
- 対象: tempo / beat grid / audioFeatures / quality / job lifecycle / lyric alignment
- 位置づけ: Manus実装前の契約提案。現行APIの実装済み仕様ではない。採用・変更はManusレビュー後に決定する。

## 0. 前提と互換性方針

本提案は次の既存資料を前提にする。

- `docs/CHATGPT_AUDIO_ANALYSIS_SPEC.md`（`chatgpt/audio-analysis-spec`ブランチ）
- `docs/CHATGPT_ACCEPTANCE_TESTS.md`（`chatgpt/audio-analysis-tests`ブランチ）
- masterの現行server実装（確認基準: `11e7b45`）

上記2つのChatGPT仕様書はmasterに統合済みとは限らない。したがって、本書も現行APIが以下のJSONを返すと主張するものではない。

互換性方針:

1. 現行の`song.audioMeta`、`song.audioFeatures`、`song.rhythm`、`lyricsText`、`lyricLines`、jobレスポンスを破壊的に変更しない。
2. 新しい推定結果は、明示したversion付きオブジェクトとして追加する。
3. 既存データの意味が不明な場合、値を推測して移行しない。
4. 自動推定値、ユーザー選択値、手動確定値を別フィールドにする。
5. 時刻の保存精度と、音源からの推定精度を混同しない。

## 1. 正規フィールド名と責務

推奨する解析結果のトップレベル構造:

| フィールド | 型 | 責務 |
|---|---|---|
| `schemaVersion` | string | 解析結果JSON全体の構造version |
| `analysisId` | string | 1回の解析結果を識別するID |
| `analysisRevision` | integer | 入力世代。既存song/jobの世代管理と一致させる |
| `inputAssetIds` | string[] | 解析に使用した入力asset snapshot |
| `algorithmVersion` | string | 推定アルゴリズム実装version |
| `tempo` | object | BPM候補・選択値・曖昧性 |
| `tempoMap` | object | 時間変化するテンポ区間 |
| `beatGrid` | object | 連続した予測拍と観測根拠 |
| `quality` | object | 機能別品質状態・警告・診断 |
| `audioFeatures` | object | 入力音源から得た低レベル特徴量 |
| `lyricAlignment` | object | 自動生成された歌詞タイミング候補 |

### 1.1 tempo

`tempo`はBPM推定のまとまりとする。

- `tempo.bpm`: 自動推定の代表BPM。候補が半/倍テンポ等で曖昧な場合は`null`。
- `tempo.selectedBpm`: ユーザーが明示的に選択・確定したBPM。未選択なら`null`。
- `tempo.candidates[]`: 自動推定候補。順位・score・根拠を保持する。
- `tempo.ambiguity`: `none` / `half_double` / `multiple_candidates` / `unknown`等。曖昧性がなければ`none`。
- `tempo.status`: 機能別状態（後述）。
- `tempo.origin`: `auto` / `user` / `imported`。

`bpm`は自動推定、`selectedBpm`は人間による選択値であり、相互に上書きしない。UIで使用する有効値は、原則として`selectedBpm ?? bpm`だが、statusが成功・許容可能であることを別途確認する。未確定を0や120などの数値で代用しない。

### 1.2 tempoMap

`tempoMap.segments[]`は局所テンポ区間を表す。区間は音源先頭基準の秒で表し、`[startSec, endSec)`の半開区間とする。

各segmentの推奨フィールド:

- `startSec`, `endSec`
- `startBeatPosition`: 区間開始時の連続拍位置（小数可）
- `bpmStart`, `bpmEnd`
- `curve`: `constant` / `linear`
- `confidence`, `origin`

拍位置は整数拍番号だけで表現しない。テンポ変化境界で連続性を保つため、連続値の`startBeatPosition`を保持し、整数`beatIndex`はbeatGrid生成時に導出する。拍子が未確定なら4/4を暗黙設定しない。

### 1.3 beatGrid

`beatGrid`は予測上の全拍を保持し、音源から直接観測された証拠と区別する。

- `beatIndex`: 0始まりの整数。グリッド内で単調増加。
- `timeSec`: 音源先頭基準の秒。
- `sampleIndex`: 指定sampleRate上の整数サンプル位置。
- `evidence`: `observed` / `interpolated`。
- `confidence`: 0〜1。根拠がない場合に高値を捏造しない。
- `sourceIds`: 根拠となったmix/stemのID。補間拍は空配列を許容。

予測拍の個数と、実際にonsetが観測された個数は別に数える。無音中の拍は削除せず、`interpolated`として残す。

### 1.4 quality

`quality`は解析全体のjob状態ではなく、機能別の品質状態を保持する。

推奨構造:

- `quality.overall`: tempo / beatGrid等の結果をまとめた品質判定。
- `quality.features`: `tempo`、`beatGrid`、`driftValidation`、`stemConsensus`、`lyricAlignment`等の機能別状態。
- `quality.warnings[]`: 機械可読codeと説明。
- `quality.needsReviewReasons[]`: 人間の確認が必要な理由。

状態語彙はセクション5を参照。jobの`status`をqualityへ流用しない。

## 2. 小数BPM・候補・未確定値

### 2.1 数値ルール

- BPMはJSON numberとして小数を保持する。整数への丸めは表示層のみ。
- 少なくとも小数第2位を保持できること。内部演算で早期に小数桁を切り捨てない。
- `null`は「未確定・値なし」。`0`は有効な未確定表現として使わない。
- BPMの単位は常にquarter-note BPM等の基準を明記する。拍子・細分解釈が未確定ならその情報も別途保持する。

### 2.2 半テンポ・倍テンポ

候補は単一の`bpm`に潰さず、候補配列として保持する。候補ごとに最低限`bpm`、`score`、`rank`を持たせる。scoreの範囲・正規化方法はalgorithmVersion単位で固定し、異なるversion間で無条件比較しない。

候補が拮抗する場合:

- `tempo.bpm = null`
- `tempo.selectedBpm = null`（ユーザー選択前）
- `tempo.ambiguity = "half_double"`
- `tempo.status = "low_confidence"`
- `quality.needsReviewReasons`へ理由を追加

ユーザーが候補を選択した場合は`selectedBpm`へ保存し、自動候補・score・元のambiguity情報を消さない。

### 2.3 未確定・手動指定

ユーザーがBPMを入力した場合は`origin: "user"`を明示し、自動推定値と区別する。手動値を自動解析の再実行で上書きしない。自動推定と手動指定が競合する場合は双方を保持し、必要に応じてレビュー状態にする。

## 3. audioFeatures version・frame・sample契約

### 3.1 現行実装で確認できる値

master `11e7b45`時点のworkerでは、次の形式で`song.audioFeatures`を保存している。

- `audioFeatures.version = 1`
- `method = "ffmpeg-f32le-rms-peak"`
- 解析sampleRate: 48,000 Hz
- worker指定`frameSamples = 4,800`（100 ms）
- `frameSec = frameSamples / sampleRate = 0.1`
- sourceごとに`assetId`、`sampleRate`、`frameSamples`、`frameSec`、`sampleCount`、`durationSec`、`envelope[]`
- envelope要素: `rms`、`peak`、`startSample`

注意: `audio-envelope.mjs`の関数デフォルトは480 samples（10 ms）だが、workerは4,800 samplesを明示指定している。契約上の実稼働値はworker指定の100 msとする。既存の`audioFeatures.version: 1`を10 msと解釈してはならない。

### 3.2 versionの意味を分離する

互換性のため、既存の`audioFeatures.version`は現行payload/layout versionとして扱う。次の拡張時には意味を混在させない。

- `audioFeatures.version`: envelope JSON構造のversion（整数）
- `audioFeatures.method`: 特徴量生成方式
- 解析結果rootの`schemaVersion`: 解析結果全体のschema
- `algorithmVersion`: BPM/onset等の推定アルゴリズムversion

frame長や特徴量方式を変更するときは、`method`または新しいversionを明示する。古いデータを新しい方式で生成したかのように読み替えない。

### 3.3 sample/timeの正本

- `sampleRate`はsourceごとに保持する。
- `startSample` / `sampleIndex`は整数サンプル位置を正本とする。
- 時刻は`timeSec = sampleIndex / sampleRate`から導出する。
- JSONに時刻を併記する場合は表示用キャッシュとして扱い、sampleIndexと不一致ならsampleIndexを優先する。
- BPMはdouble相当のJSON numberで保持し、時刻を途中でミリ秒整数へ丸めない。
- RMS/peakはJSON numberで保存し、保存時に小数桁を固定丸めしない。表示時に丸める。

### 3.4 現行frame末尾の扱い

現行decoderは完全な`frameSamples`に満たない末尾サンプルをenvelope frameとして出力しない。一方、`sampleCount`と`durationSec`には末尾サンプルを含む。このため最後のenvelope frameの終端とdurationが一致しない場合がある。

提案:

1. version 1の既存データ解釈は変更しない。
2. 将来のversionでは`tailSamples`または`droppedTailSamples`を明示し、端数frameを捨てたことを読者が判別できるようにする。
3. 部分frameを出力する設計へ変更する場合は、`validSamples`を追加し、RMS計算の分母を有効サンプル数にする。
4. どの方式を採用するかは、Manusがメモリ・保存量・後続onset処理を踏まえて決定する。

## 4. 10秒窓・半開区間・観測状態

### 4.1 区間境界

drift検証窓は音源先頭を基準に10秒単位で切り、すべて半開区間`[startSec, endSec)`とする。

durationが23.4秒なら:

- `[0, 10)`
- `[10, 20)`
- `[20, 23.4)`

境界時刻ちょうどのonsetは次の窓に含める。前窓の`endSec`と次窓の`startSec`を同じ値にし、二重計上・欠落を避ける。

### 4.2 末尾窓

- 末尾の部分窓も必ず生成する。
- 音源durationを超えて窓を延長しない。
- 窓長が10秒未満でも、観測数が十分なら通常評価してよい。
- 観測数が不足する場合は`insufficient_evidence`とし、窓自体を省略しない。

### 4.3 observed / interpolated

- `observed`: onset等の実際の音源特徴が、採用した拍位置に対応した。
- `interpolated`: 周辺のtempo map等から予測した拍で、当該拍に対応する観測onsetが確認されていない。
- `insufficient_evidence`: 拍のevidence種別ではなく、窓または機能の品質状態。無音窓を`observed`や`ok`と偽らない。

欠落onsetを補間した場合も`observed`へ変換しない。予測拍数、観測onset数、対応付け数を別々に記録する。

### 4.4 drift windowの推奨フィールド

- `startSec`, `endSec`
- `status`: `ok` / `warning` / `needs_review` / `insufficient_evidence`
- `observedCount`, `interpolatedBeatCount`, `matchedOnsetCount`
- `medianResidualMs`, `madMs`
- 必要に応じて`residualSlopeMsPerSec`と診断理由

窓ごとの検証は診断であり、10秒ごとにbeatGridのphaseをリセットする処理ではない。

## 5. job状態と機能別解析状態

### 5.1 job lifecycle

現行serverのjob状態は次を使用している。

- `queued`
- `running`
- `succeeded`
- `failed`
- `superseded`（入力世代が変わり、古いjobが無効化された状態）

jobは処理実行のライフサイクルを表す。jobが`succeeded`でも、すべての解析機能が成功・高信頼とは限らない。

### 5.2 機能別status

tempo、beatGrid、driftValidation、stemConsensus、lyricAlignment等は独立したstatusを持つ。

推奨語彙:

| status | 意味 |
|---|---|
| `pending` | 未開始 |
| `running` | 処理中 |
| `succeeded` | 機能の処理が完了し、結果を返せる |
| `low_confidence` | 結果はあるが自動確定に十分な根拠がない |
| `needs_review` | 人間の確認が必要 |
| `insufficient_evidence` | 入力・観測根拠が不足 |
| `failed` | 実行したがエラーで完了できない |
| `skipped` | 前提条件等により意図的に実行しなかった |
| `not_implemented` | 機能自体が未実装 |

`not_implemented`と`skipped`を`failed`へまとめない。空配列だけで「解析済みだが0件」と「未実装」を表現しない。

### 5.3 全体qualityの集約

`quality.overall`は各機能statusと警告理由から導出する。少なくとも次を区別する。

- `succeeded`: 必須機能が成功し、重大なレビュー理由がない。
- `low_confidence`: 解析結果はあるが主要な不確実性が残る。
- `needs_review`: ユーザー判断が必要。
- `partial`: 一部機能だけ成功し、他は未実装・スキップ等。
- `failed`: 必須処理が失敗し、利用可能な結果がない。

これは提案語彙であり、現行job statusへの追加を意味しない。APIのjob statusと混同しない。

## 6. lyrics本文・自動alignment・手動確定値の分離

現行songには`lyricsText`と`lyricLines`があり、PATCH可能なユーザーデータである。これらの既存意味を確認せずに再定義しない。

提案:

1. `lyricsText`はユーザー歌詞本文として維持し、自動解析workerは書き換えない。
2. 既存`lyricLines`は現行のユーザー編集・手動確定データとして扱い、自動alignmentで上書きしない。
3. 自動候補は別オブジェクト`lyricAlignment`へ保存する。
4. `lyricAlignment`は少なくとも`status`、`sourceLyricsRevision`または`sourceLyricsHash`、`algorithmVersion`、`candidates[]`を持つ。
5. 自動候補をユーザーが採用した場合のみ、明示的な操作で手動確定データへ反映する。
6. 再解析で候補が変わっても、過去の手動確定値を変更・削除しない。

lyricsTextのrevision/hashは、alignment生成時に参照した本文を識別するために使う。本文が変更された場合、古いalignment候補はstaleとして扱い、新本文へ自動適用しない。本文そのものをhashから復元・上書きしない。

## 7. 最小JSON例（提案）

次は将来の解析結果を説明するための例であり、現行APIレスポンスではない。

```json
{
  "schemaVersion": "1.0.0",
  "analysisId": "analysis-example-001",
  "analysisRevision": 3,
  "inputAssetIds": ["asset-main", "asset-drums"],
  "algorithmVersion": "rhythm-0.1.0",
  "tempo": {
    "status": "low_confidence",
    "unit": "quarter_bpm",
    "bpm": null,
    "selectedBpm": null,
    "ambiguity": "half_double",
    "origin": "auto",
    "candidates": [
      { "bpm": 80.0, "rank": 1, "score": 0.91 },
      { "bpm": 160.0, "rank": 2, "score": 0.89 }
    ]
  },
  "tempoMap": {
    "status": "pending",
    "segments": []
  },
  "beatGrid": {
    "status": "pending",
    "timeBase": "audio_start",
    "sampleRate": 48000,
    "beats": []
  },
  "quality": {
    "overall": "low_confidence",
    "features": {
      "tempo": "low_confidence",
      "beatGrid": "pending",
      "driftValidation": "not_implemented",
      "lyricAlignment": "not_implemented"
    },
    "warnings": ["tempo_half_double_ambiguity"],
    "needsReviewReasons": ["tempo_candidate_scores_close"]
  },
  "lyricAlignment": {
    "status": "not_implemented",
    "sourceLyricsHash": null,
    "algorithmVersion": null,
    "candidates": []
  }
}
```

## 8. Manusレビューで決めてほしい点

次の点は本書で一方的に確定せず、実装負荷・既存データ・API互換性を確認して決定する。

1. 解析結果をsong直下へ置くか、analysisId単位の履歴配列/別storeへ置くか。少なくともanalysisRevisionとinputAssetIdsを結果に結び付ける。
2. `tempo.bpm`を「自動最上位候補」とするか、「曖昧性がない場合のみ確定値」とするか。本提案は後者を採用し、候補は常に別配列へ残す。
3. `selectedBpm`をsongのユーザー設定として保存するか、analysis result内に保存するか。再解析で失われないことを優先する。
4. audioFeatures version 1の端数frame情報を、追加フィールドで補うかversion 2で明示するか。
5. 10秒窓の最小観測数、残差閾値、drift slope閾値を合成・実音源fixtureでどう校正するか。
6. `lyricLines`の現在の実運用上の意味と、手動確定値をどの既存フィールドで保持するか。

## 9. 変更範囲

本提案の成果物は新規ファイル`docs/CHATGPT_ANALYSIS_CONTRACT_PROPOSAL.md`のみ。server/**、src/**、既存docs、package.json、pnpm-lock.yaml、.env*、SlotScopeは変更しない。masterへ直接push・mergeしない。
