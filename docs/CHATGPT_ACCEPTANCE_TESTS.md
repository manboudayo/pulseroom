# PulseRoom 音声解析 受け入れテスト仕様

- 文書ID: `CHATGPT_ACCEPTANCE_TESTS`
- 版: 1.0.0-draft
- 作成日: 2026-12-03
- 対象: PCM入力、テンポ/拍推定、ドリフト検証、複数ソース統合、クリック、歌詞保護、解析状態
- 関連仕様: `docs/CHATGPT_AUDIO_ANALYSIS_SPEC.md`（`chatgpt/audio-analysis-spec`ブランチ上の設計仕様。master未統合のため、本書は単独で受け入れ条件を判定できるよう記述する。）
- 位置づけ: 実装者が合否を判定するためのテスト計画。ここに示す数値は明記した合成条件に対する受け入れ目標であり、あらゆる実音源への精度保証ではない。

## 0. テスト運用の原則

### 0.1 保存精度と推定精度を分ける

- **保存・表現精度**: sampleRate、sampleIndex、timeSec、BPMの値を丸めず保持できるかを検証する。
- **推定精度**: 音源から推定したBPM・拍位置が正解ラベルにどれだけ近いかを別に検証する。
- 48 kHz PCMの1サンプルは約20.833 µsだが、これは表現粒度であり、拍推定が20.833 µs以内で正しいことを意味しない。
- 表示上の丸め（例: BPMを小数第2位で表示）は許容する。保存値・計算値を整数BPMやミリ秒整数へ丸めることは許容しない。

### 0.2 テスト階層

1. **Unit**: PCMフレーム、RMS/peak、BPM変換、拍時刻、残差統計などの純粋関数。
2. **Integration**: FFmpegデコードから特徴量、推定、JSON結果までの連携。
3. **Regression**: 既知fixtureを固定し、変更による精度・状態の退行を検出。
4. **Manual review**: 実音源で人間の正解ラベルと照合。合成音源テストの合格を実音源性能の保証に読み替えない。

各テストは `testId`、入力fixtureのhash、アルゴリズム版、設定版、期待値、実測値、判定を記録する。

### 0.3 現在のPCM基盤に関する前提と境界

確認できる `server/audio-envelope.mjs` の現状仕様は次のとおり。

- `decodeAudioEnvelope()` はFFmpegで `f32le`、mono、既定48,000 Hzへデコードする。
- 既定 `frameSamples=480` のため、48 kHz時のフレーム長は10 ms。
- `buildEnergyEnvelope()` はfloat32 little-endian PCMを読み、RMS・peak・startSample・startSecを返す。
- 現状の関数はサンプル値を[-1, 1]へclampする。
- 現状の実装では、末尾のframeSamples未満の端数フレームはenvelopeに含めない一方、sampleCount/durationSecにはPCM全体を含める。
- 現状のdecoderは出力をmono化するため、L/R個別の解析特徴を保持する仕様にはまだ達していない。
- 現状のenvelopeだけでは、BPM推定・拍頭onset対応・10秒窓の音源に対するdrift診断・ステム統合・クリック再生・歌詞alignmentが実装済みとは判断できない。

したがってテスト結果は「現行PCM入力基盤の合格」と「後続解析機能の未実装/未検証」を分けて報告する。存在しないAPIやフィールドを実装済みと仮定しない。既存関数の契約を変更する場合は、旧テストとの互換性と移行方針を別途確認する。

## 1. PCM入力・正規化テスト

### PCM-01: 48 kHz float32 mono PCMの基本計算

**入力・前提**

- 48,000 Hz、mono、float32 little-endian。
- 480 samples/frame。
- 1秒分のPCM（48,000 samples）。
- 値は既知の正弦波または固定サンプル列。RMSとpeakを独立計算できるfixtureを使う。

**処理**

- `buildEnergyEnvelope(pcm, { sampleRate: 48000, frameSamples: 480 })` 相当を実行。
- フレーム数、各フレームの開始サンプル、開始秒、RMS、peakを照合する。

**期待結果**

- `sampleRate=48000`、`frameSamples=480`、`frameSec=0.01`。
- `sampleCount=48000`、`durationSec=1.0`。
- 端数がないため100フレーム。
- frame i の `startSample=i*480`、`startSec=i*0.01`。
- RMS/peakは入力から独立計算した値と一致する。

**許容誤差・不合格**

- RMS/peak: float32入力・float64集計を前提に絶対誤差1e-6以内を目標。
- sampleIndex: 完全一致。
- timeSec: 1e-9秒以内、またはsampleIndex/sampleRateから再現可能であること。
- サンプル位置や時刻がフレーム番号だけに置き換わる、BPM等の別単位へ変換される場合は不合格。

**失敗時診断**

`sampleRate`、`frameSamples`、`sampleCount`、PCM byteLength、期待/実測RMS、最初に不一致となったframe index。

### PCM-02: 44.1 kHz入力から48 kHzへのデコード

**入力・前提**

- 44,100 Hz WAV、mono、1 kHz sine、duration 10秒。
- FFmpegを利用可能なIntegration test。

**処理**

- `decodeAudioEnvelope()` の既定設定で48 kHzへデコードする。
- 出力サンプル数・duration・フレーム数を確認する。

**期待結果**

- 出力sampleRateは48,000 Hz。
- 出力はmono float32 PCMを基準とする。
- durationは入力10秒と一致する。
- 10 ms frameなら原則1,000フレーム。
- リサンプリングで時間軸が伸縮しない。

**許容誤差・不合格**

- duration誤差は1入力サンプルと1出力サンプル相当の合計以内を初期目標とする（約43.5 µs）。
- 端数フレームの扱いは実装契約に明記する。現行実装のように端数フレームをenvelopeから除外する場合、sampleCount/durationSecとの不一致を隠さず、テストで固定する。
- 44.1 kHzのまま48 kHzと偽って返す、またはdurationが大きく変化する場合は不合格。

**失敗時診断**

FFmpeg exit code/stderr、入力codec/sampleRate/channels、出力sampleRate/sampleCount/durationSec、frame count。

### PCM-03: stereo入力のmono化と位相相殺リスク

**入力・前提**

次の2 fixtureを使う。

1. L/R同相の同一440 Hz sine。
2. L/R逆相（R=-L）の440 Hz sine。

**処理**

- 現行decoderのmono出力を確認。
- チャンネル個別の特徴量を保持する将来実装では、L/Rとmono派生の値を比較する。

**期待結果**

- 同相fixtureではmono化後も信号が残る。
- 逆相fixtureでは単純平均monoが相殺され得ることを検出・診断できる。
- 逆相でmono envelopeがほぼ無音でも、元音源全体が無音と誤判定しない。
- 現行のmono-only decoder段階では「チャンネル別の相殺検知は未対応」と明示し、BPM解析成功扱いにしない。

**許容誤差・不合格**

- 同相fixtureのRMSは元チャンネルRMSと概ね一致（リサンプル差を除く）。
- 逆相fixtureでmonoがほぼ0になること自体はテスト失敗ではない。相殺リスクを検出できず、無音入力と同じ成功状態にすることが不合格。
- ステレオ原音情報を保持する仕様を実装した後は、L/R別メタデータを確認する。

**失敗時診断**

入力channels、各チャンネルRMS/peak、mono RMS/peak、downmix方式、warning code。

### PCM-04: 完全無音・極小信号

**入力・前提**

- A: 48 kHz float32全ゼロ、10秒。
- B: 非ゼロだが極小振幅のsine（例peak 1e-7）。

**処理**

- デコード・envelope計算・後続解析の状態を確認する。

**期待結果**

- AはPCMデコード自体と「拍の根拠がない」ことを区別する。
- AからBPMを捏造しない。テンポ機能は `low_confidence` または仕様に定義された `failed` とし、理由を付ける。
- Bは閾値・量子化・ノイズフロアの影響を受けるため、信頼度を評価し、無条件にAと同一扱いしない。

**許容誤差・不合格**

- 無音入力から任意の固定BPMを `succeeded` として返したら不合格。
- PCMデコード成功を音楽解析成功と表示したら不合格。

**失敗時診断**

RMS分布、peak分布、silentRatio、noiseFloor、featureStatus、analysisStatus。

### PCM-05: クリッピング・範囲外float・非有限値

**入力・前提**

- A: peakがちょうど1.0のPCM。
- B: 1.2、-1.2等の範囲外float32を含むPCM。
- C: NaN/Infinityを含むPCM。
- D: PCM byteLengthが4の倍数でないデータ。

**処理**

- envelope生成前後で入力検証を行う。
- clippingCount/rate等を実装する場合は、その値も照合する。

**期待結果**

- Aは正常入力。
- Bはclip相当サンプル数またはclipping warningを検出し、clampする場合も元の異常を記録する。
- Cは解析へNaNを伝播させず、入力不正として失敗させるか、明示的なsanitize warningを返す。
- Dは不完全floatサンプルを黙って正常データとして扱わず、入力エラーにする。
- 現行実装は[-1,1]へclampするが、クリッピング率を返していない。クリッピング検出が未実装の間は、その機能を未実装として扱う。

**許容誤差・不合格**

- RMS/peakにNaNが混入したまま `succeeded` になる場合は不合格。
- Bを正常音源と同じ品質スコアにする場合は不合格。
- C/Dを正常解析済みとして返す場合は不合格。

**失敗時診断**

invalidSampleCount、clippedSampleCount、pcmByteLength、sampleCount、errorCode、stderr（機密情報を除く）。

### PCM-06: 上限・タイムアウト・FFmpeg失敗

**入力・前提**

- maxSecondsを超える音源。
- maxBytes超過を起こす音源。
- タイムアウトするfake executableまたは制御可能なFFmpeg stub。
- FFmpegが存在しないケース、デコード不能ファイル。

**期待結果**

- 上限超過は `decoded_audio_too_long` 等の機械可読エラー。
- timeoutは `ffmpeg_timeout` 等で区別し、retryableの有無を定義。
- FFmpeg不在、非ゼロ終了、入力破損を同じ成功結果へ変換しない。
- 子プロセスを終了し、失敗した途中データを成功envelopeとして返さない。

**許容誤差・不合格**

- timeout検出は設定値+実行環境の許容スケジューリング誤差内。
- maxSeconds/maxBytesを超えた音源が全量メモリ展開される、または成功扱いになる場合は不合格。

**失敗時診断**

errorCode、retryable/fatal、elapsedMs、decodedBytes、limitBytes、child exit code/signal。

## 2. 小数BPM・テンポ候補テスト

### TEMPO-01: 127.35 BPMの合成クリック

**入力・前提**

- 48 kHz、mono、float32、60秒。
- 真のテンポ127.35 BPM。
- 拍頭時刻は `t(k)=phaseSec + k*60/127.35` で生成。
- 各拍に同一の短いclick pulseを加える。ノイズなしの基準fixtureと、低レベルノイズを加えたfixtureを別々に用意。
- 正解BPMと正解拍時刻をfixture metadataに保存する。

**処理**

- PCM envelope、onset特徴、テンポ候補、beat gridを生成する。
- 保存JSONと表示用値を別々に確認する。

**期待JSON（最小）**

```json
{
  "analysis": { "status": "succeeded" },
  "tempo": {
    "status": "succeeded",
    "bpm": 127.35,
    "unit": "quarter_note",
    "confidence": 1.0,
    "origin": "auto"
  },
  "beatGrid": {
    "status": "succeeded",
    "phaseSec": 0.0,
    "beats": [
      { "beatIndex": 0, "timeSec": 0.0, "evidence": "observed" },
      { "beatIndex": 1, "timeSec": 0.471... , "evidence": "observed" }
    ]
  }
}
```

JSONの小数省略記号は説明用であり、fixtureでは完全な数値を格納する。

**許容誤差・不合格**

- 合成基準fixtureのBPM絶対誤差: 0.05 BPM以内を初期目標。
- 拍時刻: 95%以上の拍が正解時刻±10 ms以内。
- 保存されたBPMは127.35の小数値を維持し、127や127.4へ丸めない。
- 目標精度を満たさない場合、結果を隠さず実測値と状態を出す。無条件に `succeeded` としない。

**失敗時診断**

推定候補上位5件、各候補スコア、推定phase、onset数、BPM誤差、拍時刻誤差中央値/p95。

### TEMPO-02: 半テンポ・倍テンポ曖昧性

**入力・前提**

- 真の拍を80 BPMとする。
- キックは80 BPMの拍頭、ハイハットは160 BPM相当（8分音符位置）で鳴る。
- 低域/高域のソースを別々に生成し、統合fixtureとする。
- 80 BPMと160 BPMの双方が周期性候補として現れるように作る。

**処理**

- 候補生成、候補順位、ambiguity判定を実行。
- 片方を確定する根拠が不足するケースを含める。

**期待JSON**

```json
{
  "tempo": {
    "status": "low_confidence",
    "selectedBpm": null,
    "candidates": [
      { "bpm": 80.0, "relation": "base", "score": 0.91 },
      { "bpm": 160.0, "relation": "double", "score": 0.89 }
    ],
    "ambiguity": "half_double",
    "needsReview": true
  }
}
```

**許容誤差・不合格**

- 80/160の候補を両方保持する。
- スコア差が事前に定めた曖昧性閾値内なら `selectedBpm` を確定しない。
- 何の追加証拠もなく「一般的なテンポ」等で80または160へ決め打ちしたら不合格。
- 追加でベース/コード変化の証拠を加えた確定fixtureは、正解候補のconfidenceが上がることを別テストで確認する。

**失敗時診断**

候補BPM、スコア差、onset interval histogram、各ソースの寄与、ambiguity threshold。

## 3. 拍グリッド・無音区間・テンポ変化

### GRID-01: ドラムのない区間でも拍グリッドを維持

**入力・前提**

- 100 BPM、4/4、60秒。
- 20〜30秒の区間だけドラム/全onsetを完全に除去。
- テンポは全区間で一定。
- 20〜30秒の無音/低活動区間の前後には明瞭な拍証拠を置く。

**処理**

- テンポマップからduration全体のbeat gridを生成。
- 観測拍と補間拍を区別する。

**期待結果**

- 20〜30秒でも拍時刻が連続して存在する。
- 無音部の拍は `evidence: "interpolated"` または同等の値。
- 無音区間があることだけでテンポやphaseをリセットしない。

**許容誤差・不合格**

- 補間拍の時刻は理論グリッドから±1 ms以内（合成fixture）。
- 無音区間内の拍欠落0。
- 無音部の拍を「音源から直接検出」と表示したら不合格。

**失敗時診断**

missingBeatCount、expectedBeatCount、observedBeatCount、interpolatedBeatCount、phaseBefore/AfterGap。

### GRID-02: テンポ変化点で拍位相が連続

**入力・前提**

- 0〜20秒は100 BPM。
- 20秒以降は120 BPM。
- 変化点は正解ラベルで明示し、拍位相は変化点で連続するよう合成。
- 変化点が拍境界にあるケースと拍の途中にあるケースを用意。

**処理**

- tempoMap segmentを生成し、境界の前後でbeatPositionを評価する。

**期待結果**

- テンポ区間が必要な場合は分割される。
- 境界のbeatPositionにジャンプがない。
- 無音で根拠のないテンポ変化を作らない。

**許容誤差・不合格**

- 合成fixtureの境界位相差: 1 ms以内相当。
- 変化点時刻: 正解±100 ms以内を初期目標。
- 変化点で二重拍、拍欠落、phase resetがあれば不合格。

**失敗時診断**

segments、start/end BPM、startBeatPosition、boundaryResidualMs、検出変化点と正解の差。

### GRID-03: 先頭無音とアウフタクト

**入力・前提**

- 先頭2秒無音。
- 最初の歌/楽器イベントは拍の途中（例: 1拍目の裏）。
- 正解拍グリッドのphaseは別途fixture metadataに保存。

**期待結果**

- 最初の音を自動的にbeatIndex 0へ固定しない。
- 曲頭からの無音を保持し、拍グリッドの位相候補を評価する。
- 候補が複数ある場合は低信頼またはneeds_review。

**不合格**

- 最初のonset=必ず1拍目と決めつける。
- 無音をトリミングした時刻を原音時刻として返す。

## 4. 10秒窓のdrift・欠落・needs_review

### DRIFT-01: 安定テンポで10秒窓を検証

**入力・前提**

- TEMPO-01と同じ127.35 BPMの60秒合成fixture。
- 全拍のonsetを明瞭にする。
- 窓は音源先頭を基準に[0,10), [10,20)...とする。

**処理**

- 連続beat gridに対し、各10秒窓で観測onsetとの対応残差を計算。
- median residual、MAD、観測数、window statusを出す。

**期待JSON**

```json
{
  "driftValidation": {
    "windowSec": 10,
    "windows": [
      {
        "startSec": 0.0,
        "endSec": 10.0,
        "observedCount": 21,
        "medianResidualMs": 0.0,
        "madMs": 0.0,
        "status": "ok"
      }
    ]
  }
}
```

実際の観測数は位相と境界規則に従う。fixtureの期待値は端点を二重カウントしない規則で固定する。

**許容誤差・不合格**

- 合成fixtureではmedian residual絶対値20 ms未満、MAD 20 ms未満を目標。
- 各窓のstart/end、observedCount、残差、statusが出る。
- 窓ごとに拍グリッドをリセットする実装は不合格。

### DRIFT-02: 徐々に増えるdriftをneeds_reviewにする

**入力・前提**

- 真のBPMは一定。
- 推定テンポをわずかに誤らせ、観測onsetと予測拍の残差が時間とともに単調増加する合成fixtureを生成。
- 例として、最初は0 ms付近、後半は+80 ms程度の残差になるよう制御する。

**処理**

- 10秒窓ごとのmedian residualを計算。
- residual対timeの傾きを評価する。

**期待結果**

- 初期窓がokでも、複数窓にわたり同方向のdriftが増えたらwarningまたはneeds_reviewへ遷移。
- 1窓ごとにphaseを自動リセットしてdriftを隠さない。
- 2窓以上の継続的driftを全体needs_reviewの根拠として記録する。

**許容誤差・不合格**

- 末尾の残差が50 msを超える制御fixtureはneeds_review。
- residual slopeと推定BPM誤差の符号定義を固定したunit testを持つ。
- driftを検出しているのに全体statusがsucceededのまま、または検証窓を再初期化して0 msに戻す場合は不合格。

**失敗時診断**

window median residual系列、MAD系列、回帰傾き、推定tempo error、needsReviewReasons。

### DRIFT-03: 拍欠落と観測不足を区別

**入力・前提**

- A: 10秒窓のうち1拍分のonsetだけ意図的に欠落。
- B: 10秒窓全体が無音。
- C: 多数のonsetが検出されるが、拍との対応が曖昧。

**期待結果**

- Aは拍グリッドを維持し、観測欠落を記録する。欠落拍をonset観測済みとしない。
- Bは `insufficient_evidence` とし、無音窓だけで曲全体をfailedにしない。
- Cは曖昧性や外れ値を残差統計に反映する。
- 予測拍の個数と観測onsetの個数を同じ値として扱わない。

**不合格**

- 無音窓を `ok` と判定する。
- 無音窓だけを根拠に曲全体をfailedにする。
- 欠落onsetを補間拍として生成した後、観測済みとしてカウントする。

### DRIFT-04: 窓境界・末尾の部分窓

**入力・前提**

- duration 23.4秒の合成音源。
- 窓幅10秒。

**期待結果**

- [0,10)、[10,20)、[20,23.4)の3窓。
- 末尾部分窓は短い窓として評価し、観測不足なら `insufficient_evidence`。
- 10秒境界で拍位相を再初期化しない。

**不合格**

- 20秒以降を捨てて検証しない。
- 最終窓を無理に10秒へ延長し、音源外のonsetを捏造する。

## 5. 全体ミックスとステム統合

### STEM-01: ミックスと一致する複数ステム

**入力・前提**

- 全体ミックス、drums、bass、guitar、vocalの4ステム。
- すべて同一テンポ・同一phase・同一duration。
- ステムのoffsetは0秒、alignment confidenceは高い。
- 全ステムは同一由来グループとして扱う。

**処理**

- 各ソースで特徴量を算出し、品質・availability・alignmentに基づく重みで統合する。

**期待結果**

- ミックスとステムで同じテンポ候補が支持される。
- ステムを追加してもBPMが不自然に変化しない。
- 同一由来のステムを独立証拠として過剰加算しない。

**許容誤差・不合格**

- 合成一定テンポのBPM誤差はTEMPO-01と同じ基準。
- 重みの合計・正規化後のスコアが再現可能。
- ステム数が増えただけで同一ソース群の影響が無制限に増加する場合は不合格。

### STEM-02: ステムとミックスのテンポ候補が不一致

**入力・前提**

- ミックスは120 BPM。
- drumsは120 BPM。
- bass stemは意図的に別テンポの誤データ、または同期ずれを持つ。
- bass stemのqualityまたはalignment confidenceを低く設定。

**期待結果**

- 低品質/低整列信頼度ステムの寄与が減る。
- ミックス・他ステムとの不一致をdiagnostic/warningとして記録。
- 不一致が解消できない場合はneeds_review。
- 低品質ステムが単独で全体テンポを上書きしない。

**不合格**

- 全ソースを同じ重みで平均し、明瞭なミックス/ドラム証拠を無視する。
- ステム間の不一致を隠す。

### STEM-03: ステムoffsetの補正

**入力・前提**

- drumsはmixと同じ開始位置。
- bass stemは+120 msの先頭offset。
- 正解offsetをfixtureに記録。

**期待結果**

- offset補正後は同じmix timebaseに揃う。
- 補正値・confidence・推定方法を保存する。
- offsetの推定が曖昧なら自動確定せずneeds_review。

**許容誤差・不合格**

- 合成fixtureのoffset推定は±5 ms以内を初期目標。
- 補正前の時刻を補正済みと偽る場合は不合格。

## 6. クリックの同一性・音量・長時間精度

### CLICK-01: 全拍で同じ音・同じ音量

**入力・前提**

- 120 BPM、4/4、2分のbeat grid。
- クリック波形は固定の同一PCM buffer。
- 強拍アクセントは無効。

**処理**

- 各拍のクリック出力区間を切り出し、同一波形・peak・RMSを比較する。

**期待結果**

- 各拍の波形サンプルが同一（出力経路での処理差を除く）。
- 各拍のgainが同じ。
- 小節頭・拍頭による音量差や音色差がない。

**許容誤差・不合格**

- 同一デジタル経路のクリックbufferはサンプル単位で完全一致。
- RMS/peakは同一bufferなら一致（浮動小数点処理差がある場合は1e-6以内）。
- 拍位置によるアクセント、音色変更、velocity変更があれば不合格。

### CLICK-02: 10分間の長時間スケジューリング

**入力・前提**

- 127.35 BPM、10分。
- 拍時刻は区間基準値から直接計算。
- 出力sampleRate 48 kHz。

**処理**

- 各targetTimeSecをsample indexへ変換し、予定サンプル位置を記録。
- 逐次加算方式との比較も診断目的で行う。

**期待結果**

- 累積誤差が時間とともに線形増大しない。
- クリックが欠落・二重発火しない。
- テンポ区間境界で時刻が連続。

**許容誤差・不合格**

- デジタルスケジューラ内部のtarget sampleと理論値の差は±1 sample以内。
- 実機の発音遅延は別計測し、解析タイムラインの精度と混同しない。
- 10分後に誤差が拍ごとに累積している場合は不合格。

### CLICK-03: 出力レイテンシ未取得時

**入力・前提**

- outputLatencyが取得できない環境。
- 同じbeat gridを使用。

**期待結果**

- 未知のレイテンシを0と断定したり、根拠のない固定値で補正しない。
- latency statusをunknown/unsupported等で記録。
- 解析上のbeat timeと実再生時刻を分ける。

**不合格**

- 未計測のレイテンシ補正を高精度の根拠として表示する。

## 7. 歌詞本文の上書き防止

### LYRIC-01: 自動解析でユーザー歌詞を変更しない

**入力・前提**

- ユーザーが入力した本文。日本語、英語、改行、句読点、繰り返し表記を含む。
- 本文revisionとhashを記録。
- 自動alignment候補が別の文言を返すfixtureを用意。

**処理**

- 歌詞タイミング候補を生成。
- 解析結果を保存し、歌詞本文を前後比較する。

**期待結果**

- `lyrics.source="user"` の本文はbyte/文字列として変更されない。
- timing candidateは別フィールドに保存。
- 自動認識テキストを本文へ反映しない。

**許容誤差・不合格**

- 歌詞本文の差分0文字。
- 改行、空白、句読点、漢字/かな、英字大小、反復記号を変更したら不合格。
- 自動認識の文章でユーザー歌詞を置換したら即時不合格。

**失敗時診断**

before/after hash、revision、diff（機密性に配慮したテスト環境のみ）、alignment method、candidate status。

### LYRIC-02: 手動確定タイムスタンプの保護

**入力・前提**

- ユーザーが1行のstartSec/endSecを手動確定。
- その後、同じ曲を別algorithmVersionで再解析。

**期待結果**

- 確定タイムスタンプは自動上書きされない。
- 新しい自動候補は別候補として保存。
- 競合があればレビュー対象として表示。

**不合格**

- 再解析によって手動確定値が黙って変更・削除される。

## 8. 解析状態・状態遷移

### STATE-01: 成功

**入力**

- 有効PCM、十分なonset、明瞭なテンポ、受け入れ条件を満たす合成fixture。

**期待結果**

- 対象機能ごとに `succeeded`。
- lyrics/sections等、実行していない機能は別状態のまま。
- テンポ推定成功を音源解析全体や他機能の成功へ拡大しない。

### STATE-02: 低信頼

**入力**

- 半/倍テンポ候補が拮抗する音源。
- 長い無音、低品質ステム、driftがある音源。

**期待結果**

- 処理自体は実行されたことを記録。
- `low_confidence`、`needs_review`理由、候補値を返す。
- ユーザーが確認できる候補を残す。

### STATE-03: 失敗

**入力**

- 破損音源、FFmpeg失敗、timeout、入力上限超過、内部例外。

**期待結果**

- `failed` と機械可読error code。
- retryable/fatalを区別。
- 途中までの特徴量があっても、成功結果として確定しない。

### STATE-04: 未実装

**入力**

- PCMとBPM候補は計算できるが、lyrics alignmentやsection detectionはまだ実装されていない状態。

**期待結果**

- BPM/beatGridは個別の状態を返す。
- lyrics/sectionsは `not_implemented`。
- 空配列だけで「解析した結果0件」と誤解させない。

### STATE-05: 状態遷移と再試行

**入力・前提**

- pending → running → succeeded の正常系。
- pending → running → failed の異常系。
- failed → retry → running → succeeded。
- running中のcancel/timeout。

**期待結果**

- job lifecycleと解析品質statusを分離。
- retry時は新しいattemptまたはanalysisIdを追跡可能にする。
- 失敗したattemptを成功として上書きしない。
- cancel/timeout後に遅れて届いた古い結果が最新結果を上書きしない。

**不合格**

- not_implementedをfailedやsucceededと同一扱いする。
- failedから再試行した結果が、別入力/別analysisIdの結果へ混ざる。

## 9. 最小JSON fixture

次は契約テスト用の最小fixtureであり、現行APIがこの構造をすでに返すという意味ではない。既存レスポンスがある場合はadapterで対応し、破壊的なAPI変更を避ける。

### FIXTURE-01: 成功したテンポ推定と未実装歌詞

```json
{
  "schemaVersion": "1.0.0",
  "analysisId": "fixture-success-001",
  "source": {
    "assetId": "asset-synthetic-12735",
    "contentHash": "sha256:fixture",
    "durationSec": 60.0,
    "sampleRate": 48000,
    "channels": 1
  },
  "analysis": {
    "status": "succeeded",
    "algorithmVersion": "test-algorithm-1",
    "warnings": []
  },
  "tempo": {
    "status": "succeeded",
    "bpm": 127.35,
    "confidence": 0.99,
    "origin": "auto"
  },
  "beatGrid": {
    "status": "succeeded",
    "beats": [
      {
        "beatIndex": 0,
        "timeSec": 0.0,
        "sampleIndex": 0,
        "evidence": "observed"
      },
      {
        "beatIndex": 1,
        "timeSec": 0.471...,
        "sampleIndex": 226...,
        "evidence": "observed"
      }
    ]
  },
  "lyrics": {
    "status": "not_implemented",
    "lines": []
  },
  "sections": {
    "status": "not_implemented",
    "items": []
  }
}
```

説明用の `...` は実JSONでは使用禁止。fixtureファイルには計算済みの完全な数値を記載する。

### FIXTURE-02: 半/倍テンポ曖昧性

```json
{
  "analysis": { "status": "low_confidence" },
  "tempo": {
    "status": "low_confidence",
    "bpm": null,
    "candidates": [
      { "bpm": 80.0, "score": 0.91 },
      { "bpm": 160.0, "score": 0.89 }
    ],
    "ambiguity": "half_double",
    "needsReview": true
  }
}
```

### FIXTURE-03: デコード失敗

```json
{
  "analysis": {
    "status": "failed",
    "error": {
      "code": "ffmpeg_timeout",
      "retryable": true
    }
  },
  "tempo": { "status": "skipped" },
  "beatGrid": { "status": "skipped" },
  "lyrics": { "status": "not_implemented" },
  "sections": { "status": "not_implemented" }
}
```

### FIXTURE-04: 無音窓あり・拍グリッド補間

```json
{
  "analysis": { "status": "low_confidence" },
  "tempo": { "status": "succeeded", "bpm": 100.0 },
  "beatGrid": {
    "status": "succeeded",
    "beats": [
      {
        "beatIndex": 20,
        "timeSec": 12.0,
        "evidence": "observed"
      },
      {
        "beatIndex": 21,
        "timeSec": 12.6,
        "evidence": "interpolated"
      }
    ]
  },
  "driftValidation": {
    "windowSec": 10,
    "windows": [
      {
        "startSec": 10.0,
        "endSec": 20.0,
        "status": "insufficient_evidence",
        "observedCount": 0,
        "interpolatedBeatCount": 16
      }
    ]
  }
}
```

## 10. 許容誤差・不合格条件の一覧

| 対象 | 合成fixtureの初期目標 | 即時不合格 |
|---|---:|---|
| PCM sampleIndex | 完全一致 | sample位置の欠落・改変 |
| PCM timeSec | 1e-9秒またはsampleRateから再現 | ミリ秒整数へ途中丸め |
| 44.1→48 kHz duration | 1入力/出力sample相当以内 | 時間軸の伸縮・rate偽装 |
| RMS/peak | 1e-6以内（基準fixture） | NaNの成功伝播 |
| BPM 127.35 | ±0.05 BPM | 整数へ丸めて保存 |
| 拍時刻 | 95%以上が±10 ms | 無音で拍が消える |
| テンポ境界 | 位相差1 ms以内（合成） | 二重拍・拍欠落・phase reset |
| 10秒drift | 安定音源でmedian/MAD各20 ms未満 | 窓境界でdriftをリセットして隠す |
| クリック | 同一bufferならサンプル一致 | 強拍アクセント・音量差 |
| 歌詞本文 | 変更0文字 | 自動解析による本文上書き |
| 未実装機能 | not_implemented | succeeded表示 |

実音源については、ジャンル・テンポ・録音条件別に中央値、p95、needs_review率、解析失敗率を報告する。合成fixtureの誤差目標を実音源全体へそのまま保証しない。

## 11. 実装順序・表示禁止文言・リリースゲート

### 11.1 実装順序とテストゲート

| 順序 | 実装対象 | 必須テスト | 次へ進む条件 |
|---:|---|---|---|
| 1 | FFmpeg PCMデコード・上限・エラー | PCM-01〜06 | デコード成功/失敗とPCMメタデータを正しく区別 |
| 2 | RMS/peak envelope・onset基礎 | PCM-01、04、05 | NaN/clip/無音を検出し、特徴量を再現可能 |
| 3 | BPM候補・小数値・位相 | TEMPO-01、02 | 小数BPM保持、半/倍候補を失わない |
| 4 | 連続拍グリッド | GRID-01〜03 | 無音中も継続、境界位相が連続 |
| 5 | 10秒drift検証 | DRIFT-01〜04 | onsetとの残差を計測し、観測不足を区別 |
| 6 | 全体ミックス/ステム統合 | STEM-01〜03 | offset・quality・由来相関を反映 |
| 7 | クリックスケジューラ | CLICK-01〜03 | 音量一定、sample位置と実出力遅延を分離 |
| 8 | 歌詞保護/タイムライン | LYRIC-01〜02 | 本文と手動確定値を上書きしない |
| 9 | 状態・履歴・再解析 | STATE-01〜05 | 未実装/低信頼/失敗/成功が混ざらない |
| 10 | 実音源ベンチマーク | 12.2相当の実音源評価 | 精度分布・制限・対象範囲を公開できる |

### 11.2 UI/APIで表示してはいけない文言

以下は該当機能の実装・検証・状態が満たされない限り表示禁止。

- PCMをデコードしただけの段階: 「音源解析完了」「BPM解析済み」「高精度解析済み」
- RMS/peakだけの段階: 「拍を検出しました」「テンポを確定しました」
- 候補が曖昧な段階: 「BPM確定」「正確なテンポ」
- 無音区間を補間している段階: 「すべての拍を音源から検出」
- 10秒drift未実装: 「10秒ごとにズレを自動補正」
- ステム統合未実装: 「全楽器を解析済み」「全パートを統合済み」
- クリック未実装: 「サンプル精度で同期したクリック」
- forced alignment未実装: 「歌詞同期済み」「歌詞タイミング解析済み」
- section detection未実装: 「曲構成を自動解析済み」
- 解析失敗/未実装: 「解析成功」「解析完了」

代わりに実際の状態に応じて、例えば「音声データを読み込みました」「テンポ候補を計算しました（要確認）」「この機能は未実装です」「解析に失敗しました」のように、実行済み処理と限界を具体的に表現する。

### 11.3 リリースゲート

- 対象機能のUnit/Integration testがCIで実行される。
- 合成fixtureの期待値と実測値をレポートする。
- 失敗fixtureが成功状態にすり替わらない。
- 実音源で評価した場合は、音源利用権限・匿名化・保管期間を確認する。
- 新しい解析結果JSONはschemaVersionとalgorithmVersionを持つ。
- 手動確定値と歌詞本文の非破壊性テストを通す。
- 未実装機能のUI表示をレビューする。
- テストが未実行の場合は「テスト合格」と報告しない。

---

## 変更範囲の宣言

今回の成果物は `docs/CHATGPT_ACCEPTANCE_TESTS.md` の新規ファイル1つのみ。実装コード、`server/**`、`src/**`、`package.json`、`pnpm-lock.yaml`、既存docs、SlotScopeは変更しない。masterへの直接push・mergeは行わない。
