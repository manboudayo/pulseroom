import { useRef, useState, type TouchEvent } from "react";
import { AnalysisView } from "./components/AnalysisView";
import { AuthPanel } from "./components/AuthPanel";
import { DashboardView } from "./components/DashboardView";
import { LyricsView } from "./components/LyricsView";
import { PracticeView } from "./components/PracticeView";
import { TopBar } from "./components/TopBar";
import type { AssetKind } from "./domain/music";
import { parseLyrics } from "./domain/sections";
import { usePracticeAudio } from "./hooks/usePracticeAudio";
import { usePulseRoomSync } from "./hooks/usePulseRoomSync";
import type { SelectableStemPart } from "./lib/labels";
import { formatBpm } from "./lib/rhythm";

type ViewName = "dashboard" | "analysis" | "practice" | "lyrics";

/**
 * Composition root only: API/localStorage sync lives in usePulseRoomSync,
 * audio/transport lifecycle in usePracticeAudio, and each screen in
 * src/components. Nothing here changes the rendered behaviour.
 */
export default function App() {
  const {
    project,
    updateProject,
    apiStatus,
    authToken,
    authEmail,
    setAuthEmail,
    authCode,
    setAuthCode,
    authError,
    authBusy,
    login,
    logout,
    startAnalysis,
  } = usePulseRoomSync();

  const [view, setView] = useState<ViewName>("dashboard");
  const [codeName, setCodeName] = useState("");
  const [codeStartSec, setCodeStartSec] = useState("");
  const [codeEndSec, setCodeEndSec] = useState("");
  const [practiceMode, setPracticeMode] = useState<"lyrics" | "code" | "both">("both");
  const [keyOffset, setKeyOffset] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [loopSectionId, setLoopSectionId] = useState<string>("");
  const [selectedStemParts, setSelectedStemParts] = useState<SelectableStemPart[]>(() => (project.confirmedStemParts?.filter((part) => part !== "mix") as SelectableStemPart[] | undefined) ?? ["vocal", "drums", "bass", "guitar", "piano", "synth", "strings"]);
  const [instrumentConfirmed, setInstrumentConfirmed] = useState(project.instrumentConfirmationStatus === "confirmed");
  const practiceTouchStartRef = useRef<number | null>(null);

  const selectedAsset = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const loopSection = project.sections.find((section) => section.id === loopSectionId);
  const audio = usePracticeAudio({ project, updateProject, loopSection });
  const { currentTime } = audio;

  const sectionIndexForLyric = (lyricId: string) => project.sections.findIndex((section) => section.lyricLineIds.includes(lyricId));
  const activeSection = project.sections.find((section) => currentTime >= section.startSec && currentTime < section.endSec);
  const activeLyric = project.lyricLines.find((line) => line.startSec !== null && currentTime >= line.startSec && (line.endSec === null || currentTime < line.endSec));
  const activeCode = project.futureCodes.find((code) => code.startSec !== null && currentTime >= code.startSec && (code.endSec === null || currentTime < code.endSec));

  const importLyrics = () => {
    const parsed = parseLyrics(project.lyricsText, project.durationSec);
    const candidateLines = parsed.lines.map((line) => {
      const section = parsed.sections.find((candidate) => candidate.lyricLineIds.includes(line.id));
      const sectionLines = section?.lyricLineIds.length ?? 1;
      const lineIndex = section?.lyricLineIds.indexOf(line.id) ?? 0;
      const sectionDuration = (section?.endSec ?? project.durationSec) - (section?.startSec ?? 0);
      const startSec = (section?.startSec ?? 0) + (sectionDuration * lineIndex) / sectionLines;
      const endSec = (section?.startSec ?? 0) + (sectionDuration * (lineIndex + 1)) / sectionLines;
      return { ...line, startSec, endSec };
    });
    updateProject({ lyricLines: candidateLines, sections: parsed.sections });
  };

  const importAttachment = async (file: File) => {
    const localUrl = URL.createObjectURL(file);
    const kind: AssetKind = file.type.startsWith("image/") ? "image" : file.type.includes("json") ? "analysis" : file.type.startsWith("text/") ? "lyrics" : "other";
    const asset = { id: `asset-${Date.now()}`, name: file.name, kind, mimeType: file.type || "application/octet-stream", bytes: file.size, localUrl };
    if (kind === "lyrics" || file.name.toLowerCase().endsWith(".md")) {
      const text = await file.text();
      updateProject({ assets: [...project.assets, asset], lyricsText: text });
    } else {
      updateProject({ assets: [...project.assets, asset] });
    }
  };

  const updateLyricTime = (id: string, value: string, field: "startSec" | "endSec") => {
    const time = value === "" ? null : Number(value);
    updateProject({ lyricLines: project.lyricLines.map((line) => line.id === id ? { ...line, [field]: Number.isFinite(time) ? time : null } : line) });
  };

  const addCodeEvent = () => {
    const name = codeName.trim();
    if (!name) return;
    const startSec = codeStartSec === "" ? null : Number(codeStartSec);
    const endSec = codeEndSec === "" ? null : Number(codeEndSec);
    updateProject({ futureCodes: [...project.futureCodes, { id: `code-${Date.now()}`, name, startSec: Number.isFinite(startSec) ? startSec : null, endSec: Number.isFinite(endSec) ? endSec : null, confidence: null, source: "user" }] });
    setCodeName("");
    setCodeStartSec("");
    setCodeEndSec("");
  };

  const handlePracticeTouchStart = (event: TouchEvent<HTMLElement>) => {
    practiceTouchStartRef.current = event.touches[0]?.clientY ?? null;
  };

  const handlePracticeTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = practiceTouchStartRef.current;
    const end = event.changedTouches[0]?.clientY;
    practiceTouchStartRef.current = null;
    if (start === null || end === undefined) return;
    const delta = end - start;
    if (delta < -40) setSettingsOpen(true);
    if (delta > 40) setSettingsOpen(false);
  };

  return (
    <div className="app-shell">
      <TopBar apiStatus={apiStatus} authToken={authToken} onLogout={logout} />
      <nav className="nav-tabs" aria-label="画面"><button className={view === "dashboard" ? "active" : ""} onClick={() => setView("dashboard")}>曲ライブラリ</button><button className={view === "analysis" ? "active" : ""} onClick={() => setView("analysis")}>解析ワークスペース</button><button className={view === "practice" ? "active" : ""} onClick={() => setView("practice")}>練習プレイヤー</button><button className={view === "lyrics" ? "active" : ""} onClick={() => setView("lyrics")}>歌詞・セクション</button></nav>
      <main className="main-content">
        {apiStatus === "auth-required" && <AuthPanel authEmail={authEmail} setAuthEmail={setAuthEmail} authCode={authCode} setAuthCode={setAuthCode} authBusy={authBusy} authError={authError} login={login} />}
        <section className="hero"><div><p className="kicker">PRECISION PRACTICE / 10-SECOND CHECKS</p><h1>{project.title}</h1><p className="muted">ドラム単独ではなく、音源全体の合意から拍を推定。BPMは整数に丸めず、{project.rhythm.sampleRate.toLocaleString()}Hzのサンプル位置で保持します。</p></div><div className="hero-metric"><span>推定BPM</span><strong>{formatBpm(project.rhythm.globalBpm)}</strong><small>小数テンポ · {project.rhythm.meter.numerator}/{project.rhythm.meter.denominator}</small></div></section>

        {view === "dashboard" && <DashboardView project={project} updateProject={updateProject} selectedAsset={selectedAsset} importAudio={audio.importAudio} importStem={audio.importStem} importAttachment={importAttachment} selectedStemParts={selectedStemParts} setSelectedStemParts={setSelectedStemParts} instrumentConfirmed={instrumentConfirmed} setInstrumentConfirmed={setInstrumentConfirmed} startAnalysis={startAnalysis} setView={setView} />}
        {view === "analysis" && <AnalysisView project={project} startAnalysis={startAnalysis} />}
        {view === "practice" && <PracticeView project={project} updateProject={updateProject} setView={setView} selectedAsset={selectedAsset} activeSection={activeSection} activeLyric={activeLyric} activeCode={activeCode} loopSection={loopSection} audio={audio} orientation={orientation} setOrientation={setOrientation} settingsOpen={settingsOpen} setSettingsOpen={setSettingsOpen} practiceMode={practiceMode} setPracticeMode={setPracticeMode} keyOffset={keyOffset} setKeyOffset={setKeyOffset} loopSectionId={loopSectionId} setLoopSectionId={setLoopSectionId} handlePracticeTouchStart={handlePracticeTouchStart} handlePracticeTouchEnd={handlePracticeTouchEnd} />}
        {view === "lyrics" && <LyricsView project={project} updateProject={updateProject} importLyrics={importLyrics} updateLyricTime={updateLyricTime} sectionIndexForLyric={sectionIndexForLyric} codeName={codeName} setCodeName={setCodeName} codeStartSec={codeStartSec} setCodeStartSec={setCodeStartSec} codeEndSec={codeEndSec} setCodeEndSec={setCodeEndSec} addCodeEvent={addCodeEvent} />}
      </main>
      <footer><span>PulseRoom / 高精度タイムライン基盤</span><span>コード手入力・タイムライン保存対応 / 自動推定は解析ジョブ接続待ち</span></footer>
    </div>
  );
}
