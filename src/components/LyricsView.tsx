import type { SongProject } from "../domain/music";
import { sectionColors, sectionKindLabel, sectionTemplates } from "../domain/sections";
import { formatTime } from "../lib/rhythm";

type Props = {
  project: SongProject;
  updateProject: (patch: Partial<SongProject>) => void;
  importLyrics: () => void;
  updateLyricTime: (id: string, value: string, field: "startSec" | "endSec") => void;
  sectionIndexForLyric: (lyricId: string) => number;
  codeName: string;
  setCodeName: (value: string) => void;
  codeStartSec: string;
  setCodeStartSec: (value: string) => void;
  codeEndSec: string;
  setCodeEndSec: (value: string) => void;
  addCodeEvent: () => void;
};

/** 歌詞・セクション・タイムライン・コード手入力の画面。 */
export function LyricsView(props: Props) {
  const { project, updateProject, importLyrics, updateLyricTime, sectionIndexForLyric, codeName, setCodeName, codeStartSec, setCodeStartSec, codeEndSec, setCodeEndSec, addCodeEvent } = props;
  return (
    <section className="lyrics-layout"><section className="panel"><div className="panel-heading"><div><p className="kicker">USER LYRICS</p><h2>歌詞を貼り付け</h2></div><span className="badge neutral">正本データ</span></div><textarea className="lyrics-input" value={project.lyricsText} onChange={(event) => updateProject({ lyricsText: event.target.value })} rows={12} placeholder="行ごとに歌詞を入力。空行でセクションを分けます。" /><button className="primary" onClick={importLyrics}>セクション候補を作成</button><p className="hint">歌詞はユーザー提供データを正本にし、音源解析はタイミング候補の補助に使います。</p></section><section className="panel"><div className="panel-heading"><div><p className="kicker">TIMELINE</p><h2>歌詞タイムテーブル</h2></div><span className="badge neutral">{project.sections.length} sections</span></div><div className="naming-guide"><strong>命名ルール</strong><span>役割名を先に置き、回数は数字で表します。派生部分は <b>'</b> を付けます。色は左端の細いラインだけに使い、歌詞の文字色とは重ねません。</span><div className="template-chips">{sectionTemplates.map((template, index) => <span className="template-chip" title={template.description} style={{ borderColor: sectionColors[index] }} key={template.name}><i style={{ backgroundColor: sectionColors[index] }} />{template.name}</span>)}</div></div>{project.sections.length === 0 ? <p className="muted">まだセクション候補がありません。歌詞を貼り付けて「セクション候補を作成」を押してください。</p> : <div className="section-list">{project.sections.map((section, index) => <div className="section-card" style={{ borderLeftColor: sectionColors[index % sectionColors.length] }} key={section.id}><div><strong>{section.name}</strong><small>{formatTime(section.startSec)} – {formatTime(section.endSec)} · {sectionKindLabel(section.kind)}</small></div><span>{section.lyricLineIds.length}行</span></div>)}</div>}<div className="lyric-table">{project.lyricLines.map((line, index) => { const sectionIndex = sectionIndexForLyric(line.id); return <div className="lyric-row" style={{ borderLeftColor: sectionIndex >= 0 ? sectionColors[sectionIndex % sectionColors.length] : "#284256" }} key={line.id}><span>{String(index + 1).padStart(2, "0")}</span><strong>{line.text}</strong><input aria-label={`${index + 1}行目開始秒`} type="number" step="0.000001" min="0" placeholder="開始秒" value={line.startSec ?? ""} onChange={(event) => updateLyricTime(line.id, event.target.value, "startSec")} /><input aria-label={`${index + 1}行目終了秒`} type="number" step="0.000001" min="0" placeholder="終了秒" value={line.endSec ?? ""} onChange={(event) => updateLyricTime(line.id, event.target.value, "endSec")} /></div>; })}</div><div className="codes-panel"><div className="codes-heading"><div><p className="kicker">CHORDS / FUTURE CODES</p><h3>コードを仮登録</h3></div><span className="badge neutral">手入力・保存準備済み</span></div><p className="hint">自動コード推定は後で解析ジョブへ接続します。今は耳コピしたコード名と開始・終了秒を先に保存できます。</p><div className="code-form"><input aria-label="コード名" value={codeName} onChange={(event) => setCodeName(event.target.value)} placeholder="例: Am7 / C / Fmaj7" /><input aria-label="コード開始秒" type="number" min="0" step="0.000001" value={codeStartSec} onChange={(event) => setCodeStartSec(event.target.value)} placeholder="開始秒" /><input aria-label="コード終了秒" type="number" min="0" step="0.000001" value={codeEndSec} onChange={(event) => setCodeEndSec(event.target.value)} placeholder="終了秒" /><button className="secondary" onClick={addCodeEvent}>コードを追加</button></div>{project.futureCodes.length > 0 && <div className="code-list">{project.futureCodes.map((code) => <div className="code-row" key={code.id}><strong>{code.name}</strong><span>{code.startSec === null ? "開始未設定" : formatTime(code.startSec)} – {code.endSec === null ? "終了未設定" : formatTime(code.endSec)}</span></div>)}</div>}</div></section></section>
  );
}
