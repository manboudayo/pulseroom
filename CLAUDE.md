# PulseRoom Claude Instructions

このリポジトリはPulseRoomです。SlotScopeとは完全に別物です。

## 禁止事項

- `/home/ubuntu/slotscope`を編集しない。
- SlotScopeの公開URL、WebDev設定、Git設定を変更しない。
- `.env`、secret、ログインコード、private data、`server/data/`をcommitしない。
- YouTube取得をFrontendへ直接実装しない。許可されたBackend経路と利用条件を確認する。
- 実音源解析が未接続なのに「解析済み」と表示する仕様へ変更しない。

## 作業順

1. `docs/ARCHITECTURE.md`（構成とつなぎ目）、`PULSEROOM_CLAUDE_HANDOFF.md`、`README.md`、`TODO.md`を読む。新しいファイルの1行目には `// [役割] …` を書き、`node scripts/file-map.mjs` で `docs/FILE_MAP.md` を更新する。
2. 変更範囲をPulseRoomリポジトリ内に限定する。
3. 小さな変更単位で実装する。
4. `./node_modules/.bin/tsc -b`、`node node_modules/vite/bin/vite.js build --config vite.config.ts`、`node --check server/index.mjs`を実行する。
5. API変更は未認証401、認証済み成功、異常系をテストする。
6. 音源処理ではduration、sample rate、BPM小数、sample index、10秒検証窓を失わない。
7. ユーザー提供歌詞を正本にし、自動認識結果は候補として保存する。
8. 重い音声処理はHTTPリクエスト内で実行せず、ジョブ/worker化する。

## 現在の最優先

PulseRoom専用APIをHTTPSで公開可能な構成にし、FrontendのVITE_API_BASE_URLから到達させる。その後、private storageの署名URL、Frontend音源アップロード、FFmpegメタデータ解析、解析ジョブworkerの順に進める。
