# 司令塔への引き継ぎ（最初にこれを読む）

更新: 2026-12-05。司令塔（ChatGPT）に最初に貼る1枚。詳しい構成は [ARCHITECTURE.md](ARCHITECTURE.md)、過去の経緯は `PULSEROOM_CLAUDE_HANDOFF.md`、やることの一覧は `TODO.md`。

## 1. アプリと体制

- **PulseRoom**：仲間内だけで使うバンド練習アプリ（商用利用なし）。曲ごとに音源・歌詞・コードをまとめ、拍・拍子・テンポ変化を解析してクリックを鳴らし、ステム再生ができる。
- **リポジトリ**：manboudayo/pulseroom（非公開）、ブランチ `main`。SlotScopeとは完全に別物。
- **役割分担**

| 担当 | やること |
|---|---|
| ユーザー | 各AIへの依頼文の中継、デプロイ、GitHubの設定 |
| 司令塔（ChatGPT） | 次の作業の決定、他AIへの依頼文づくり、返答の突き合わせ |
| Claude | リポジトリの実装・テスト・実音源での検証・PRとマージ。1回1テーマで依頼する |
| Gemini / Perplexity | 調査（曲の拍子の裏取り、ライブラリ・ライセンスの調査など） |
| Manus | ビルドと公開だけ（クレジットが少ない） |

- 依頼文には「📋 ○○ に貼る」の見出しを付け、他AIに指示を出すときはユーザーに伝える。返答は【AI名】で始まる。

## 2. 守ること（CLAUDE.md より）

- `/home/ubuntu/slotscope` を編集しない。SlotScopeの公開URL・WebDev設定・Git設定を変えない。
- `.env`、secret、ログインコード、private data、`server/data/` をcommitしない。
- YouTube取得をFrontendに直接実装しない（サーバーが yt-dlp で取り込む）。
- 実音源解析が未接続なのに「解析済み」と表示しない。
- 新しいファイルの1行目に `// [役割] …` を書き、`node scripts/file-map.mjs` で `docs/FILE_MAP.md` を更新する。
- 拍の判定は厳密に（ms・小数）。前のり／後のり（ノリ）は誤差に数えない。

## 3. 今できていること

- 音源の解析（BPM小数・拍グリッド・拍子・テンポ変化）、クリック、手動タイムテーブル編集（クリックは編集に追従）。
- 拍の階層の自動判定：24時=162.010、青い春=199.999、美しい鰭=98.008 と、正解に一致（24時は162が正解）。
- 拍子の自動検出：24時の7拍子（1:53.4〜2:06.3）、美しい鰭の7/8が3か所。
- 自動ステム分離（Demucs）と再生。入れるかは `STEM_SEPARATION=demucs` のビルド引数で決まる。
- 内部チェック（`server/contracts.mjs`）と通しテスト。`npm run test:api` が217件通る。

## 4. 残りの作業（優先順）

1. 7/8が偶数個並ぶとき、7/4としてまとめて表示する（`server/meter-analysis.mjs`）。
2. 24時 2:06〜2:21 に余計な 9/8・7/8 が出る。4/4に戻す。
3. 青い春・美しい鰭に残る余計な拍子変化を減らす。
4. 「解析結果を書き出す」ボタン（実曲の確認用に解析JSONを出す）。
5. 解析の正確さと演奏のゆれを分けて表示する（方針A）。
6. **デプロイ**（ユーザー側）：GitHubの既定ブランチを `main` に／秘密値を作る（`PULSEROOM_AUTH_SECRET`、`PULSEROOM_LOGIN_CODES`、`PULSEROOM_TRUST_PROXY=1`）／Manusに公開だけを依頼（`docs/DEPLOY.md`、メモリ4GB以上）。公開後は `/api/health` が `"store":"mysql","storage":"manus-private"` か確認し、実際のDemucs分離を試す。
7. 公開後の実曲確認：YouTube取り込み、ステム分離、拍子の精度。

## 5. Claudeへ依頼するときのコツ

- 1回1テーマにする。例：「7/8の偶数連続を7/4表示にする。実曲3曲と合成テストを壊さない」。
- 完了条件を書く。例：「24時の2:06〜2:21が4/4で、`npm run test:api` が全部通る」。
- 他AIの調査結果を渡すときは、必要な部分だけ貼る（全文は貼らない）。
- 軽い作業（文言・ドキュメント・小さな修正）はSonnet、拍子検出のような難所だけOpusにすると使用量が減る。

## 6. 開発の手順（Claudeが使う）

- 確認：`./node_modules/.bin/tsc -b` → `node node_modules/vite/bin/vite.js build --config vite.config.ts` → `node --check server/index.mjs` → `npm run test:api`。
- 実曲の精度確認は作業用スクリプトで行う。サンドボックスからYouTubeには届かないため、WAVを添付してもらう。
- PRはブランチ → squashマージ。マージ後のブランチ削除はできない（403）。
