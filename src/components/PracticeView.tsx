// [役割] 画面: 練習プレイヤー（歌詞・コード表示、クリック、テンポ追従、ループ、ステム音量）
import type { RefObject } from "react";
import type { FutureCodeEvent, LyricLine, RhythmAnalysis, Section, SongProject, TrackAsset } from "../domain/music";
import { sectionKindLabel, stemPartLabel } from "../lib/lyrics";
import { formatBpm, formatTime } from "../lib/rhythm";
import type { DeviceProfile, OrientationMode, ResolvedOrientation } from "../lib/viewport";

interface PracticeViewProps {
  project: SongProject;
  effectiveRhythm: RhythmAnalysis;
  selectedAsset?: TrackAsset;
  audioUrl: string | null;
  audioRef: RefObject<HTMLAudioElement | null>;
  deviceProfile: DeviceProfile;
  deviceLabel: string;
  orientationMode: OrientationMode;
  effectiveOrientation: ResolvedOrientation;
  isCompactLandscape: boolean;
  settingsOpen: boolean;
  practiceMode: "lyrics" | "code" | "both";
  clickEnabled: boolean;
  clickVolume: number;
  countInBeats: 0 | 4 | 8;
  countInActive: boolean;
  countInBeat: number;
  tempoMultiplier: number;
  keyOffset: number;
  loopSection?: Section;
  activeSection?: Section;
  activeLyric?: LyricLine;
  nextLyric?: LyricLine;
  activeCode?: FutureCodeEvent;
  nextCode?: FutureCodeEvent;
  currentTime: number;
  isPlaying: boolean;
  stemVolumes: Record<string, number>;
  stemMuted: Record<string, boolean>;
  micStatus: "off" | "requesting" | "ready" | "error";
  micLevel: number;
  onSetOrientationMode: (mode: OrientationMode) => void;
  onSetSettingsOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  onSetPracticeMode: (mode: "lyrics" | "code" | "both") => void;
  onToggleClick: () => void;
  tempoFollowAvailable: boolean;
  followTempo: boolean;
  onToggleFollowTempo: () => void;
  onSetClickVolume: (v: number) => void;
  onSetCountInBeats: (beats: 0 | 4 | 8) => void;
  onSetDemoMeter: (num: 3 | 4 | 6, den: 4 | 8) => void;
  onSetTempoMultiplier: (next: number) => void;
  onSetKeyOffset: (next: number) => void;
  onToggleLoopSection: () => void;
  onSetStemVolume: (part: string, v: number) => void;
  onToggleStemMute: (part: string) => void;
  /** Parts that have a stem to play (uploaded or split automatically). */
  stemPartsAvailable: string[];
  autoStemParts: string[];
  stemPlayback: boolean;
  onToggleStemPlayback: () => void;
  onToggleMic: () => void;
  onSeek: (timeSec: number) => void;
  onTogglePlayback: () => void;
  onAudioLoadedMetadata: (duration: number) => void;
  onAudioTimeUpdate: (time: number) => void;
  onAudioEnded: () => void;
  onTouchStart: (event: React.TouchEvent<HTMLElement>) => void;
  onTouchEnd: (event: React.TouchEvent<HTMLElement>) => void;
  onNavigate: (view: "dashboard" | "analysis" | "practice" | "lyrics") => void;
}

export function PracticeView({
  project,
  effectiveRhythm,
  selectedAsset,
  audioUrl,
  audioRef,
  deviceProfile,
  deviceLabel,
  orientationMode,
  effectiveOrientation,
  isCompactLandscape,
  settingsOpen,
  practiceMode,
  clickEnabled,
  clickVolume,
  countInBeats,
  countInActive,
  countInBeat,
  tempoMultiplier,
  keyOffset,
  loopSection,
  activeSection,
  activeLyric,
  nextLyric,
  activeCode,
  nextCode,
  currentTime,
  isPlaying,
  stemVolumes,
  stemMuted,
  micStatus,
  micLevel,
  onSetOrientationMode,
  onSetSettingsOpen,
  onSetPracticeMode,
  onToggleClick,
  tempoFollowAvailable,
  followTempo,
  onToggleFollowTempo,
  onSetClickVolume,
  onSetCountInBeats,
  onSetDemoMeter,
  onSetTempoMultiplier,
  onSetKeyOffset,
  onToggleLoopSection,
  onSetStemVolume,
  onToggleStemMute,
  stemPartsAvailable,
  autoStemParts,
  stemPlayback,
  onToggleStemPlayback,
  onToggleMic,
  onSeek,
  onTogglePlayback,
  onAudioLoadedMetadata,
  onAudioTimeUpdate,
  onAudioEnded,
  onTouchStart,
  onTouchEnd,
  onNavigate,
}: PracticeViewProps) {
  const screenClass = [
    "practice-screen",
    `device-${deviceProfile}`,
    effectiveOrientation,
    isCompactLandscape ? "compact-landscape" : "",
    settingsOpen ? "settings-open" : "",
  ].filter(Boolean).join(" ");

  return (
    <section className={screenClass} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <header className="practice-header">
        <button className="practice-back" onClick={() => onNavigate("dashboard")}>← 戻る</button>
        <div className="practice-title">
          <strong>{project.title}</strong>
          <small>{project.artist} · {deviceLabel}</small>
        </div>
        <div className="practice-header-actions">
          <div className="segmented orientation-quick" aria-label="歌詞の縦横モード">
            <button
              type="button"
              className={orientationMode === "auto" ? "active" : ""}
              onClick={() => onSetOrientationMode("auto")}
              title="端末の回転に自動追従"
            >
              自動
            </button>
            <button
              type="button"
              className={orientationMode === "portrait" ? "active" : ""}
              onClick={() => onSetOrientationMode("portrait")}
            >
              縦
            </button>
            <button
              type="button"
              className={orientationMode === "landscape" ? "active" : ""}
              onClick={() => onSetOrientationMode("landscape")}
            >
              横
            </button>
          </div>
        </div>
      </header>

      <div className="practice-meta">
        <span className="section-pill">{activeSection?.name ?? "セクション未設定"}</span>
        <span className="practice-song-title">
          {activeSection ? sectionKindLabel(activeSection.kind) : "歌詞・コード表示"} · {formatBpm(effectiveRhythm.globalBpm * tempoMultiplier)} BPM
        </span>
        <span className="key-pill">キー {keyOffset > 0 ? `+${keyOffset}` : keyOffset}</span>
      </div>

      {countInActive && (
        <div className="count-in-display">
          カウントイン <b>{countInBeat} / {countInBeats}</b>
        </div>
      )}

      <div className={`lyric-stage ${effectiveOrientation}`}>
        <div className="lyric-stage-primary">
          {practiceMode !== "code" && (
            <div className="lyric-stage-line">
              {activeLyric?.text ?? "歌詞タイムラインを確認中"}
            </div>
          )}
          {practiceMode === "code" && (
            <div className="lyric-stage-code solo">{activeCode?.name ?? "コード未登録"}</div>
          )}
          {effectiveOrientation === "portrait" && practiceMode === "both" && (
            <div className="lyric-stage-code">{activeCode?.name ?? "コード未登録"}</div>
          )}
          {effectiveOrientation === "portrait" && practiceMode !== "code" && nextLyric && (
            <div className="lyric-stage-line next-line">{nextLyric.text}</div>
          )}
        </div>

        {effectiveOrientation === "landscape" && (
          <aside className="lyric-stage-aside">
            {practiceMode !== "lyrics" && (
              <div className="aside-card">
                <small>現在のコード</small>
                <div className="lyric-stage-code">{activeCode?.name ?? "コード未登録"}</div>
                {nextCode && <span className="aside-next">次: {nextCode.name}</span>}
              </div>
            )}
            {practiceMode !== "code" && (
              <div className="aside-card">
                <small>次の歌詞</small>
                <div className="aside-next-lyric">{nextLyric?.text ?? "— 曲の終端 —"}</div>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Persistent compact transport strip for instant control on phone/iPad/PC */}
      <div className="practice-quickbar">
        <button type="button" className="quick-btn" onClick={() => onSeek(currentTime - 5)} aria-label="5秒戻る">↶5s</button>
        <button type="button" className="quick-play" onClick={onTogglePlayback} aria-label="再生または一時停止">
          {isPlaying ? "Ⅱ" : "▶"}
        </button>
        <button type="button" className="quick-btn" onClick={() => onSeek(currentTime + 5)} aria-label="5秒進む">5s↷</button>
        <span className="quick-time">{formatTime(currentTime)} / {formatTime(project.durationSec)}</span>
        <button
          type="button"
          className={`quick-btn ${clickEnabled ? "on" : ""}`}
          onClick={onToggleClick}
        >
          ♩{clickEnabled ? "ON" : "OFF"}
        </button>
        <button
          type="button"
          className="quick-btn"
          onClick={() => onSetSettingsOpen((prev) => !prev)}
        >
          {settingsOpen ? "閉じる" : "設定"}
        </button>
      </div>

      {deviceProfile === "desktop" && (
        <div className="shortcut-hint">
          ショートカット: Space 再生/停止 · ←/→ ±5秒 · L 縦横切替 · C クリック · S 設定パネル
        </div>
      )}

      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          className="practice-audio-hidden"
          onLoadedMetadata={(event) => {
            const duration = event.currentTarget.duration;
            if (Number.isFinite(duration) && duration > 0) onAudioLoadedMetadata(duration);
          }}
          onTimeUpdate={(event) => onAudioTimeUpdate(event.currentTarget.currentTime)}
          onEnded={onAudioEnded}
        />
      )}

      <div className="practice-settings-sheet" aria-hidden={!settingsOpen}>
        <div className="sheet-grabber" onClick={() => onSetSettingsOpen(false)} />
        <div className="sheet-heading">
          <strong>練習設定</strong>
          <button onClick={() => onSetSettingsOpen(false)}>閉じる</button>
        </div>

        <div className="sheet-scroll">
          <div className="setting-row">
            <span>
              歌詞の表示向き
              <small className="setting-help">現在: {effectiveOrientation === "landscape" ? "横画面" : "縦画面"} ({deviceLabel})</small>
            </span>
            <div className="segmented">
              <button className={orientationMode === "auto" ? "active" : ""} onClick={() => onSetOrientationMode("auto")}>自動</button>
              <button className={orientationMode === "portrait" ? "active" : ""} onClick={() => onSetOrientationMode("portrait")}>縦</button>
              <button className={orientationMode === "landscape" ? "active" : ""} onClick={() => onSetOrientationMode("landscape")}>横</button>
            </div>
          </div>

          <div className="setting-row">
            <span>
              再生前カウントイン
              <small className="setting-help">{effectiveRhythm.meter.numerator}/{effectiveRhythm.meter.denominator} 拍基準</small>
            </span>
            <div className="segmented">
              <button className={countInBeats === 0 ? "active" : ""} onClick={() => onSetCountInBeats(0)}>なし</button>
              <button className={countInBeats === 4 ? "active" : ""} onClick={() => onSetCountInBeats(4)}>4拍</button>
              <button className={countInBeats === 8 ? "active" : ""} onClick={() => onSetCountInBeats(8)}>8拍</button>
            </div>
          </div>

          <div className="setting-row">
            <span>拍子 <small className="setting-help">拍グリッドを切替</small></span>
            <div className="segmented">
              <button className={effectiveRhythm.meter.numerator === 3 && effectiveRhythm.meter.denominator === 4 ? "active" : ""} onClick={() => onSetDemoMeter(3, 4)}>3/4</button>
              <button className={effectiveRhythm.meter.numerator === 4 && effectiveRhythm.meter.denominator === 4 ? "active" : ""} onClick={() => onSetDemoMeter(4, 4)}>4/4</button>
              <button className={effectiveRhythm.meter.numerator === 6 && effectiveRhythm.meter.denominator === 8 ? "active" : ""} onClick={() => onSetDemoMeter(6, 8)}>6/8</button>
            </div>
          </div>

          <div className="live-follow-card">
            <div>
              <strong>演奏追従モード</strong>
              <small>{micStatus === "ready" ? "マイク入力を監視中（自動拍追従は未接続）" : "バンド演奏向け・現在は入力レベル確認まで"}</small>
            </div>
            <button onClick={onToggleMic}>
              {micStatus === "ready" ? "停止" : micStatus === "requesting" ? "許可待ち" : "マイクを開始"}
            </button>
            <div className="mic-meter">
              <span style={{ width: `${Math.round(micLevel * 100)}%` }} />
            </div>
            {micStatus === "error" && <em>マイクを利用できません。ブラウザの許可設定を確認してください。</em>}
          </div>

          <label className="volume-setting">
            クリック音量 <b>{Math.round(clickVolume * 100)}%</b>
            <input
              type="range"
              min="0"
              max="0.8"
              step="0.001"
              value={clickVolume}
              onChange={(event) => onSetClickVolume(Number(event.target.value))}
            />
          </label>

          {stemPartsAvailable.length > 0 && (
            <div className="stem-playback-row">
              <button type="button" className={`big-click ${stemPlayback ? "active" : ""}`} onClick={onToggleStemPlayback}>
                {stemPlayback ? "ステムで再生中" : "元の音源で再生中"}
              </button>
              <span className="hint">
                {stemPlayback
                  ? "パートごとに音量・ミュートを変えられます（自分のパートを消してマイナスワン練習）。"
                  : "「ステムで再生」にすると、下の各パートの音量が効きます。"}
                {autoStemParts.length > 0 && ` 自動分離：${autoStemParts.map(stemPartLabel).join("・")}`}
              </span>
            </div>
          )}

          <div className="stem-volume-grid">
            {Object.entries(stemVolumes).filter(([part]) => stemPartsAvailable.length === 0 || stemPartsAvailable.includes(part)).map(([part, volume]) => {
              const isMuted = Boolean(stemMuted[part]);
              return (
                <div className={`stem-mixer-card ${isMuted ? "muted" : ""}`} key={part}>
                  <div className="stem-mixer-top">
                    <span>{stemPartLabel(part)}</span>
                    <button type="button" className="tiny-button" onClick={() => onToggleStemMute(part)}>
                      {isMuted ? "解除" : "ミュート"}
                    </button>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={isMuted ? 0 : volume}
                    onChange={(event) => onSetStemVolume(part, Number(event.target.value))}
                  />
                  <b>{isMuted ? "MUTE" : `${Math.round(volume * 100)}%`}</b>
                </div>
              );
            })}
          </div>

          <div className="practice-toolbar">
            <div className="mode-tabs">
              <button className={practiceMode === "lyrics" ? "active" : ""} onClick={() => onSetPracticeMode("lyrics")}>歌詞</button>
              <button className={practiceMode === "code" ? "active" : ""} onClick={() => onSetPracticeMode("code")}>コード</button>
              <button className={practiceMode === "both" ? "active" : ""} onClick={() => onSetPracticeMode("both")}>歌詞＋コード</button>
            </div>
            <button className={`big-click ${clickEnabled ? "active" : ""}`} onClick={onToggleClick}>
              ♩ クリック {clickEnabled ? "ON" : "OFF"}
            </button>
            {tempoFollowAvailable && (
              <button
                className={`big-click follow-tempo ${followTempo ? "active" : ""}`}
                onClick={onToggleFollowTempo}
                title="解析で見つかったテンポ変化（候補）にクリックを合わせます"
              >
                テンポ追従 {followTempo ? "ON" : "OFF"}
              </button>
            )}
          </div>

          <div className="practice-secondary-actions">
            <button onClick={onToggleLoopSection}>
              ↻ {loopSection ? `${loopSection.name} ループ中` : "セクションループ"}
            </button>
            <button onClick={() => onNavigate("lyrics")}>歌詞・資料を編集 ▼</button>
          </div>

          <div className="practice-controls">
            <div className="step-control">
              <button onClick={() => onSetTempoMultiplier(Math.max(0.5, Number((tempoMultiplier - 0.05).toFixed(2))))}>−</button>
              <span>テンポ <b>{formatBpm(effectiveRhythm.globalBpm * tempoMultiplier)}</b> · {Math.round(tempoMultiplier * 100)}%</span>
              <button onClick={() => onSetTempoMultiplier(Math.min(1.5, Number((tempoMultiplier + 0.05).toFixed(2))))}>＋</button>
            </div>
            <div className="step-control">
              <button onClick={() => onSetKeyOffset(Math.max(-12, keyOffset - 1))}>−</button>
              <span>キー <b>{keyOffset > 0 ? `+${keyOffset}` : keyOffset}</b></span>
              <button onClick={() => onSetKeyOffset(Math.min(12, keyOffset + 1))}>＋</button>
            </div>
          </div>

          <div className="transport-large">
            <button onClick={() => onSeek(0)}>|◀</button>
            <button onClick={() => onSeek(currentTime - 10)}>↶</button>
            <button className="play-large" onClick={onTogglePlayback}>{isPlaying ? "Ⅱ" : "▶"}</button>
            <button onClick={() => onSeek(currentTime + 10)}>↷</button>
            <button onClick={() => onSeek(project.durationSec)}>▶|</button>
          </div>

          <div className="practice-time">{formatTime(currentTime)} <span>/ {formatTime(project.durationSec)}</span></div>
          <input
            className="practice-range"
            type="range"
            min="0"
            max={Math.max(1, project.durationSec)}
            step="0.001"
            value={currentTime}
            onChange={(event) => onSeek(Number(event.target.value))}
          />
          <div className="practice-footer-note">
            {selectedAsset ? `音源: ${selectedAsset.name}` : "デモ再生中"} · クリック音量 {Math.round(clickVolume * 100)}%
          </div>
        </div>
      </div>
    </section>
  );
}
