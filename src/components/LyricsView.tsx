// [役割] 画面: 歌詞・セクション・コード（タイミング編集、自動推定、コード候補の採用）
import { useState } from "react";
import type { ChordCandidate, SongProject } from "../domain/music";
import { isAdopted } from "../lib/chord-candidates";
import { sectionColors, sectionKindLabel, sectionTemplates } from "../lib/lyrics";
import { formatTime } from "../lib/rhythm";

interface LyricsViewProps {
  project: SongProject;
  currentTime: number;
  activeLyricId?: string;
  codeName: string;
  codeStartSec: string;
  codeEndSec: string;
  onSetCodeName: (v: string) => void;
  onSetCodeStartSec: (v: string) => void;
  onSetCodeEndSec: (v: string) => void;
  onUpdateLyricsText: (text: string) => void;
  onImportLyrics: () => void;
  onUpdateLyricTime: (id: string, value: string, field: "startSec" | "endSec") => void;
  alignBusy: boolean;
  alignMessage: string;
  alignError: string;
  canAlignLyrics: boolean;
  onAlignLyrics: () => void;
  onAddCodeEvent: () => void;
  onDeleteCodeEvent: (id: string) => void;
  onAdoptChordCandidates: (chords: ChordCandidate[]) => void;
  onSeekTo: (timeSec: number) => void;
}

export function LyricsView({
  project,
  currentTime,
  activeLyricId,
  codeName,
  codeStartSec,
  codeEndSec,
  onSetCodeName,
  onSetCodeStartSec,
  onSetCodeEndSec,
  onUpdateLyricsText,
  onImportLyrics,
  onUpdateLyricTime,
  alignBusy,
  alignMessage,
  alignError,
  canAlignLyrics,
  onAlignLyrics,
  onAddCodeEvent,
  onDeleteCodeEvent,
  onAdoptChordCandidates,
  onSeekTo,
}: LyricsViewProps) {
  const candidates = project.chordCandidates ?? null;
  const pendingCandidates = candidates ? candidates.chords.filter((chord) => !isAdopted(project.futureCodes, chord)) : [];
  const [displayMode, setDisplayMode] = useState<"edit" | "portrait-sheet" | "landscape-sheet">("edit");
  const sectionIndexForLyric = (lyricId: string) =>
    project.sections.findIndex((section) => section.lyricLineIds.includes(lyricId));

  return (
    <div className="lyrics-view-root">
      <div className="lyrics-mode-bar">
        <div>
          <p className="kicker">LYRICS DISPLAY MODE</p>
          <strong>歌詞表示モードを切替（編集 / 縦画面 / 横画面）</strong>
        </div>
        <div className="segmented">
          <button
            type="button"
            className={displayMode === "edit" ? "active" : ""}
            onClick={() => setDisplayMode("edit")}
          >
            編集モード
          </button>
          <button
            type="button"
            className={displayMode === "portrait-sheet" ? "active" : ""}
            onClick={() => setDisplayMode("portrait-sheet")}
          >
            縦画面表示
          </button>
          <button
            type="button"
            className={displayMode === "landscape-sheet" ? "active" : ""}
            onClick={() => setDisplayMode("landscape-sheet")}
          >
            横画面表示
          </button>
        </div>
      </div>

      {displayMode !== "edit" ? (
        <section className={`lyrics-sheet ${displayMode}`}>
          {project.sections.length === 0 ? (
            <p className="muted">セクションがありません。編集モードで歌詞を入力して「セクション候補を作成」を押してください。</p>
          ) : (
            <div className="lyrics-sheet-grid">
              {project.sections.map((section, sectionIdx) => {
                const color = sectionColors[sectionIdx % sectionColors.length];
                const lines = section.lyricLineIds
                  .map((id) => project.lyricLines.find((line) => line.id === id))
                  .filter((line): line is NonNullable<typeof line> => Boolean(line));
                const codes = project.futureCodes.filter(
                  (code) => code.startSec !== null && code.startSec >= section.startSec && code.startSec < section.endSec,
                );
                return (
                  <article className="sheet-section" style={{ borderLeftColor: color }} key={section.id}>
                    <header className="sheet-section-header">
                      <strong>{section.name}</strong>
                      <small>{formatTime(section.startSec)} – {formatTime(section.endSec)} · {sectionKindLabel(section.kind)}</small>
                    </header>
                    {codes.length > 0 && (
                      <div className="sheet-code-bar">
                        {codes.map((code) => (
                          <span key={code.id} className="sheet-code-pill">{code.name}</span>
                        ))}
                      </div>
                    )}
                    <div className="sheet-lines">
                      {lines.map((line) => (
                        <button
                          type="button"
                          key={line.id}
                          className={`sheet-line ${line.id === activeLyricId ? "active" : ""}`}
                          onClick={() => {
                            if (line.startSec !== null) onSeekTo(line.startSec);
                          }}
                        >
                          <span className="sheet-line-text">{line.text}</span>
                          {line.startSec !== null && <small>{formatTime(line.startSec)}</small>}
                        </button>
                      ))}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        <section className="lyrics-layout">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="kicker">USER LYRICS</p>
                <h2>歌詞を貼り付け</h2>
              </div>
              <span className="badge neutral">正本データ</span>
            </div>
            <textarea
              className="lyrics-input"
              value={project.lyricsText}
              onChange={(event) => onUpdateLyricsText(event.target.value)}
              rows={12}
              placeholder="行ごとに歌詞を入力。空行でセクションを分けます。"
            />
            <div className="button-row">
              <button className="primary" onClick={onImportLyrics}>セクション候補を作成</button>
              <button
                type="button"
                className="secondary"
                disabled={alignBusy || !canAlignLyrics}
                onClick={onAlignLyrics}
                title="音声を文字起こししてユーザー正本歌詞の各行タイミング候補を自動推定します（歌詞文字列は変更しません）"
              >
                {alignBusy ? "タイミング推定中…" : "音声からタイミング自動推定"}
              </button>
            </div>
            {alignMessage && <p className="hint">{alignMessage}</p>}
            {alignError && <p className="error-text">{alignError}</p>}
            <p className="hint">歌詞はユーザー提供データを正本にし、音源解析はタイミング候補の補助に使います。</p>
          </section>

          <section className="panel">
            <div className="panel-heading">
              <div>
                <p className="kicker">TIMELINE</p>
                <h2>歌詞タイムテーブル</h2>
              </div>
              <span className="badge neutral">{project.sections.length} sections</span>
            </div>
            <div className="naming-guide">
              <strong>命名ルール</strong>
              <span>役割名を先に置き、回数は数字で表します。派生部分は <b>'</b> を付けます。色は左端の細いラインだけに使い、歌詞の文字色とは重ねません。</span>
              <div className="template-chips">
                {sectionTemplates.map((template, index) => (
                  <span className="template-chip" title={template.description} style={{ borderColor: sectionColors[index] }} key={template.name}>
                    <i style={{ backgroundColor: sectionColors[index] }} />
                    {template.name}
                  </span>
                ))}
              </div>
            </div>

            {project.sections.length === 0 ? (
              <p className="muted">まだセクション候補がありません。歌詞を貼り付けて「セクション候補を作成」を押してください。</p>
            ) : (
              <div className="section-list">
                {project.sections.map((section, index) => (
                  <div className="section-card" style={{ borderLeftColor: sectionColors[index % sectionColors.length] }} key={section.id}>
                    <div>
                      <strong>{section.name}</strong>
                      <small>{formatTime(section.startSec)} – {formatTime(section.endSec)} · {sectionKindLabel(section.kind)}</small>
                    </div>
                    <span>{section.lyricLineIds.length}行</span>
                  </div>
                ))}
              </div>
            )}

            <div className="lyric-table">
              {project.lyricLines.map((line, index) => {
                const sectionIndex = sectionIndexForLyric(line.id);
                return (
                  <div
                    className={`lyric-row ${line.id === activeLyricId ? "active" : ""}`}
                    style={{ borderLeftColor: sectionIndex >= 0 ? sectionColors[sectionIndex % sectionColors.length] : "#284256" }}
                    key={line.id}
                  >
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <div>
                      <strong>{line.text}</strong>
                      {line.alignmentSource && (
                        <small className="muted" style={{ display: "block", fontSize: "0.72rem" }}>
                          {line.alignmentSource === "aligned"
                            ? `自動一致 ${Math.round((line.confidence ?? 0) * 100)}%`
                            : line.alignmentSource === "interpolated"
                              ? "前後補間"
                              : line.alignmentSource === "manual"
                                ? "手動調整"
                                : "未一致"}
                        </small>
                      )}
                    </div>
                    <div className="lyric-time-cell">
                      <input
                        aria-label={`${index + 1}行目開始秒`}
                        type="number"
                        step="0.001"
                        min="0"
                        placeholder="開始秒"
                        value={line.startSec ?? ""}
                        onChange={(event) => onUpdateLyricTime(line.id, event.target.value, "startSec")}
                      />
                      <button
                        type="button"
                        className="stamp-btn"
                        title="現在の再生時刻を開始秒にセット"
                        onClick={() => onUpdateLyricTime(line.id, currentTime.toFixed(3), "startSec")}
                      >
                        今
                      </button>
                    </div>
                    <div className="lyric-time-cell">
                      <input
                        aria-label={`${index + 1}行目終了秒`}
                        type="number"
                        step="0.001"
                        min="0"
                        placeholder="終了秒"
                        value={line.endSec ?? ""}
                        onChange={(event) => onUpdateLyricTime(line.id, event.target.value, "endSec")}
                      />
                      <button
                        type="button"
                        className="stamp-btn"
                        title="現在の再生時刻を終了秒にセット"
                        onClick={() => onUpdateLyricTime(line.id, currentTime.toFixed(3), "endSec")}
                      >
                        今
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="codes-panel">
              <div className="codes-heading">
                <div>
                  <p className="kicker">CHORDS / FUTURE CODES</p>
                  <h3>コードを仮登録</h3>
                </div>
                <span className="badge neutral">手入力＋推定候補</span>
              </div>
              <p className="hint">耳コピしたコード名と開始・終了秒を保存できます。解析を実行すると、音源から推定したコードが下に「候補」として出るので、合っているものだけ採用してください。</p>
              {candidates && (
                <div className="chord-candidates">
                  <div className="chord-candidates-head">
                    <strong>音源からの推定候補 {candidates.chords.length}件</strong>
                    <span className="badge review">候補（未確定）</span>
                    {candidates.chords.length > 0 && (
                      <button
                        type="button"
                        className="tiny-button"
                        disabled={pendingCandidates.length === 0}
                        onClick={() => onAdoptChordCandidates(pendingCandidates)}
                      >
                        {pendingCandidates.length === 0 ? "すべて採用済み" : `未採用の${pendingCandidates.length}件をすべて採用`}
                      </button>
                    )}
                  </div>
                  {candidates.chords.length === 0 ? (
                    <p className="hint">はっきりしたコードは見つかりませんでした。</p>
                  ) : (
                    <div className="code-list candidate-list">
                      {candidates.chords.map((chord) => {
                        const adopted = isAdopted(project.futureCodes, chord);
                        return (
                          <div className={`code-row${adopted ? " adopted" : ""}`} key={`${chord.name}-${chord.startSec}`}>
                            <button type="button" className="chord-seek" onClick={() => onSeekTo(chord.startSec)} title="この位置へ移動">
                              <strong>{chord.name}</strong>
                            </button>
                            <div className="code-row-right">
                              <span>
                                {formatTime(chord.startSec)} – {formatTime(chord.endSec)} ・ 確度 {Math.round(chord.confidence * 100)}%
                              </span>
                              <button type="button" className="tiny-button" disabled={adopted} onClick={() => onAdoptChordCandidates([chord])}>
                                {adopted ? "採用済み" : "採用"}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div className="code-form">
                <input
                  aria-label="コード名"
                  value={codeName}
                  onChange={(event) => onSetCodeName(event.target.value)}
                  placeholder="例: Am7 / C / Fmaj7"
                />
                <input
                  aria-label="コード開始秒"
                  type="number"
                  min="0"
                  step="0.001"
                  value={codeStartSec}
                  onChange={(event) => onSetCodeStartSec(event.target.value)}
                  placeholder="開始秒"
                />
                <input
                  aria-label="コード終了秒"
                  type="number"
                  min="0"
                  step="0.001"
                  value={codeEndSec}
                  onChange={(event) => onSetCodeEndSec(event.target.value)}
                  placeholder="終了秒"
                />
                <button className="secondary" onClick={onAddCodeEvent}>コードを追加</button>
              </div>
              {project.futureCodes.length > 0 && (
                <div className="code-list">
                  {project.futureCodes.map((code) => (
                    <div className="code-row" key={code.id}>
                      <strong>
                        {code.name}
                        {code.source === "audio_model" && <span className="badge neutral code-source">推定</span>}
                      </strong>
                      <div className="code-row-right">
                        <span>
                          {code.startSec === null ? "開始未設定" : formatTime(code.startSec)} – {code.endSec === null ? "終了未設定" : formatTime(code.endSec)}
                        </span>
                        <button type="button" className="tiny-button danger" onClick={() => onDeleteCodeEvent(code.id)}>
                          削除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </section>
      )}
    </div>
  );
}
