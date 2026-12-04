// [役割] 画面全体の組み立て。曲データの状態を持ち、各フック（hooks/）と各画面（components/）をつなぐ
import { useEffect, useMemo, useRef, useState } from "react";
import { AnalysisView } from "./components/AnalysisView";
import { AuthGate } from "./components/AuthGate";
import { DashboardView } from "./components/DashboardView";
import { LyricsView } from "./components/LyricsView";
import { PracticeView } from "./components/PracticeView";
import { TopBar } from "./components/TopBar";
import type { AppView } from "./domain/app-state";
import type { ChordCandidate, ManualRhythmOverrides, SelectableStemPart, SongProject, StemAsset, TrackAsset } from "./domain/music";
import { restoreProject, toPersistableProject } from "./domain/project-storage";
import { useApiSync } from "./hooks/useApiSync";
import { useAuth } from "./hooks/useAuth";
import { useMicrophoneMonitor } from "./hooks/useMicrophoneMonitor";
import { usePlayback } from "./hooks/usePlayback";
import { usePracticeShortcuts } from "./hooks/usePracticeShortcuts";
import { useUploadQueue } from "./hooks/useUploadQueue";
import {
  alignLyricsOnServer,
  deleteAssetOnServer,
  fetchAssetSignedUrl,
  importYouTubeOnServer,
  requestAnalysisOnServer,
  retryJobOnServer,
} from "./lib/api";
import { assetKindForFile, makeInitialProject, parseLyrics } from "./lib/lyrics";
import { byStart, cursorAt } from "./lib/practice-cursor";
import { adoptChordCandidates } from "./lib/chord-candidates";
import { activeTimeline, timelineBeats, timelineFromAnalysis } from "./lib/timeline";
import { applyManualRhythmOverrides } from "./lib/rhythm";
import { useViewportLayout } from "./lib/viewport";

const STORAGE_KEY = "pulseroom:demo-song:v2";
const DEFAULT_STEM_PARTS: SelectableStemPart[] = ["vocal", "drums", "bass", "guitar", "piano", "synth", "strings"];

export default function App() {
  const viewport = useViewportLayout();
  const [project, setProject] = useState<SongProject>(() => {
    const fresh = makeInitialProject();
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) return fresh;
      return restoreProject(JSON.parse(stored) as unknown, fresh);
    } catch {
      return fresh;
    }
  });

  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeError, setYoutubeError] = useState("");
  const [apiNotice, setApiNotice] = useState("");
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [alignBusy, setAlignBusy] = useState(false);
  const [alignMessage, setAlignMessage] = useState("");
  const [alignError, setAlignError] = useState("");

  const [view, setView] = useState<AppView>("dashboard");
  const [clickEnabled, setClickEnabled] = useState(true);
  const [followTempo, setFollowTempo] = useState(false);
  const [clickVolume, setClickVolume] = useState(0.28);
  const [countInBeats, setCountInBeats] = useState<0 | 4 | 8>(4);
  const [tempoMultiplier, setTempoMultiplier] = useState(1);
  const [loopSectionId, setLoopSectionId] = useState<string>("");
  const [codeName, setCodeName] = useState("");
  const [codeStartSec, setCodeStartSec] = useState("");
  const [codeEndSec, setCodeEndSec] = useState("");
  const [practiceMode, setPracticeMode] = useState<"lyrics" | "code" | "both">("both");
  const [keyOffset, setKeyOffset] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [stemVolumes, setStemVolumes] = useState<Record<string, number>>({
    vocal: 1,
    drums: 1,
    bass: 1,
    guitar: 1,
    piano: 1,
    synth: 1,
    strings: 1,
    other: 1,
  });
  const [stemMuted, setStemMuted] = useState<Record<string, boolean>>({});
  const [stemUrls, setStemUrls] = useState<Record<string, string>>({});
  // null = automatic: play the stems when they make up the whole song (drums, bass, vocal, other).
  const [stemPlaybackChoice, setStemPlaybackChoice] = useState<boolean | null>(null);
  const stemPartsAvailable = useMemo(() => Object.keys(stemUrls).filter((part) => stemUrls[part]), [stemUrls]);
  const fullStemSet = ["drums", "bass", "vocal", "other"].every((part) => stemPartsAvailable.includes(part));
  const stemPlaybackOn = stemPartsAvailable.length > 0 && (stemPlaybackChoice ?? fullStemSet);
  const [assetPreviewUrls, setAssetPreviewUrls] = useState<Record<string, string>>({});
  const [selectedStemParts, setSelectedStemParts] = useState<SelectableStemPart[]>(
    () => (project.confirmedStemParts?.filter((part) => part !== "mix") as SelectableStemPart[] | undefined) ?? DEFAULT_STEM_PARTS,
  );
  const [instrumentConfirmed, setInstrumentConfirmed] = useState(project.instrumentConfirmationStatus === "confirmed");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const audioContextRef = useRef<AudioContext | null>(null);
  const { micStatus, micLevel, startMicrophone, stopMicrophone } = useMicrophoneMonitor(audioContextRef);
  const practiceTouchStartRef = useRef<number | null>(null);

  const updateProject = (patch: Partial<SongProject>) =>
    setProject((prev) => ({ ...prev, ...patch, updatedAt: new Date().toISOString() }));

  // Effective rhythm applies user's manual overrides non-destructively over raw analysis
  const effectiveRhythm = useMemo(
    () => applyManualRhythmOverrides(project.rhythm, project.manualRhythmOverrides),
    [project.rhythm, project.manualRhythmOverrides],
  );

  // Persist locally
  useEffect(() => {
    try {
      const persistable = toPersistableProject(project);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable));
    } catch {
      // Ignore quota errors in restricted browsers
    }
  }, [project]);

  const auth = useAuth({
    onLogin: () => apiSync.setApiStatus("offline"),
    onLogout: () => apiSync.resetSession(),
  });
  const authToken = auth.authToken;
  const apiSync = useApiSync(project, authToken, { setProject, setAudioUrl, setStemUrls, setAssetPreviewUrls });
  const { apiStatus, setApiStatus, apiSongReady, apiSongIdRef } = apiSync;
  const queueUpload = useUploadQueue({
    apiSongReady,
    apiSongIdRef,
    authToken,
    setProject,
    setAudioUrl,
    setStemUrls,
    setAssetPreviewUrls,
    setApiNotice,
    setApiStatus,
  });

  const selectedAsset = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const loopSection = project.sections.find((section) => section.id === loopSectionId);

  // The click alone switches to the tempo-following grid; every display keeps the constant grid.
  const tempoFollowAvailable = Boolean(effectiveRhythm.variableBeatGrid && effectiveRhythm.variableBeatGrid.length >= 2);
  // Click source, in priority order: the user's corrected timetable → tempo-following grid (if on) → constant grid.
  const autoTimeline = useMemo(() => timelineFromAnalysis(effectiveRhythm), [effectiveRhythm]);
  const timeline = useMemo(() => activeTimeline(project.manualTimeline, autoTimeline), [project.manualTimeline, autoTimeline]);
  const timelineGrid = useMemo(
    () => (timeline.manual ? timelineBeats(timeline, project.durationSec || effectiveRhythm.durationSec, effectiveRhythm.sampleRate) : []),
    [timeline, project.durationSec, effectiveRhythm.durationSec, effectiveRhythm.sampleRate],
  );
  const clickRhythm = useMemo(() => {
    if (timelineGrid.length >= 2) return { ...effectiveRhythm, beatGrid: timelineGrid };
    if (followTempo && tempoFollowAvailable && effectiveRhythm.variableBeatGrid) return { ...effectiveRhythm, beatGrid: effectiveRhythm.variableBeatGrid };
    return effectiveRhythm;
  }, [timelineGrid, followTempo, tempoFollowAvailable, effectiveRhythm]);
  const playback = usePlayback({
    audioUrl,
    durationSec: project.durationSec,
    rhythm: clickRhythm,
    tempoMultiplier,
    loopSection,
    clickEnabled,
    clickVolume,
    countInBeats,
    stemUrls,
    stemVolumes,
    stemMuted,
    stemPlayback: stemPlaybackOn,
    audioContextRef,
  });
  const { audioRef, currentTime, isPlaying, togglePlayback, seekTo } = playback;

  const activeSection = project.sections.find((section) => currentTime >= section.startSec && currentTime < section.endSec);
  const { active: activeLyric, next: nextLyric } = useMemo(() => cursorAt(project.lyricLines, currentTime), [project.lyricLines, currentTime]);
  const sortedCodes = useMemo(() => byStart(project.futureCodes), [project.futureCodes]);
  const { active: activeCode, next: nextCode } = useMemo(() => cursorAt(sortedCodes, currentTime), [sortedCodes, currentTime]);

  usePracticeShortcuts(view === "practice", {
    togglePlayback,
    seekBy: (deltaSec) => seekTo(currentTime + deltaSec),
    toggleOrientation: () =>
      viewport.setOrientationMode(viewport.effectiveOrientation === "landscape" ? "portrait" : "landscape"),
    toggleClick: () => setClickEnabled((v) => !v),
    toggleSettings: () => setSettingsOpen((v) => !v),
    closeSettings: () => setSettingsOpen(false),
  });

  const importAudio = (file: File) => {
    const localUrl = URL.createObjectURL(file);
    const asset: TrackAsset = {
      id: `audio-${Date.now()}`,
      name: file.name,
      kind: "audio",
      mimeType: file.type || "audio/mpeg",
      bytes: file.size,
      localUrl,
    };
    setAudioUrl(localUrl);
    setApiNotice("");
    queueUpload({ localId: asset.id, file, kind: "audio" });
    updateProject({
      title: file.name.replace(/\.[^.]+$/, ""),
      sourceAssetId: asset.id,
      assets: [asset, ...project.assets.filter((item) => item.kind !== "audio")],
      rhythm: { ...project.rhythm, status: "idle", note: "音源を読み込みました。「解析を開始」でサーバー解析を実行できます。" },
    });
  };

  const importAttachment = (file: File) => {
    const localUrl = URL.createObjectURL(file);
    const kind = assetKindForFile(file);
    const asset: TrackAsset = {
      id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      kind,
      mimeType: file.type || "application/octet-stream",
      bytes: file.size,
      localUrl,
    };
    if (kind === "image") {
      setAssetPreviewUrls((prev) => ({ ...prev, [asset.id]: localUrl }));
    }
    queueUpload({ localId: asset.id, file, kind });
    updateProject({ assets: [...project.assets, asset] });
  };

  const importStem = (part: SelectableStemPart, file: File) => {
    const localUrl = URL.createObjectURL(file);
    const stem: StemAsset = {
      id: `stem-${part}-${Date.now()}`,
      name: file.name,
      kind: "audio",
      part,
      mimeType: file.type || "audio/wav",
      bytes: file.size,
      localUrl,
    };
    setStemUrls((prev) => ({ ...prev, [part]: localUrl }));
    queueUpload({ localId: stem.id, file, kind: "audio", part });
    updateProject({ stems: [stem, ...project.stems.filter((item) => item.part !== part)] });
  };

  const handleDeleteAsset = async (assetId: string) => {
    if (apiSongReady && apiSongIdRef.current) {
      const result = await deleteAssetOnServer(apiSongIdRef.current, assetId, authToken);
      if (!result.ok) {
        setApiNotice(result.error ?? "ファイル削除に失敗しました。");
        return;
      }
    }
    setApiNotice("ファイルを削除しました。");
    const removedStem = project.stems.find((s) => s.id === assetId);
    if (removedStem) {
      setStemUrls((prev) => {
        const next = { ...prev };
        delete next[removedStem.part];
        return next;
      });
    }
    if (project.sourceAssetId === assetId) setAudioUrl(null);
    updateProject({
      sourceAssetId: project.sourceAssetId === assetId ? null : project.sourceAssetId,
      assets: project.assets.filter((a) => a.id !== assetId),
      stems: project.stems.filter((s) => s.id !== assetId),
    });
  };

  const handleLoadAssetPreview = async (asset: TrackAsset): Promise<string | null> => {
    if (asset.localUrl) return asset.localUrl;
    if (assetPreviewUrls[asset.id]) return assetPreviewUrls[asset.id];
    if (!apiSongIdRef.current) return null;
    const url = await fetchAssetSignedUrl(apiSongIdRef.current, asset.id, authToken);
    if (url) setAssetPreviewUrls((prev) => ({ ...prev, [asset.id]: url }));
    return url;
  };

  const importFromYouTube = async () => {
    const rawUrl = project.youtubeUrl.trim();
    if (!rawUrl) {
      setYoutubeError("YouTubeのURLを入力してください。");
      return;
    }
    if (!apiSongIdRef.current) {
      setYoutubeError("APIへの接続後に取り込めます。ログイン状態を確認してください。");
      return;
    }
    setYoutubeBusy(true);
    setYoutubeError("");
    setApiNotice("");
    try {
      const body = await importYouTubeOnServer(apiSongIdRef.current, rawUrl, authToken);
      const playbackUrl = await fetchAssetSignedUrl(apiSongIdRef.current, body.asset.id, authToken);
      if (playbackUrl) setAudioUrl(playbackUrl);
      const uploadedAsset: TrackAsset = { ...body.asset, localUrl: playbackUrl ?? undefined };
      let jobId: string | null = project.analysisJobId;
      const analysis = await requestAnalysisOnServer(apiSongIdRef.current, authToken).catch(() => null);
      if (analysis?.ok) jobId = analysis.jobId;
      updateProject({
        title: body.song?.title || project.title,
        artist: body.song?.artist || project.artist,
        youtubeUrl: body.song?.youtubeUrl || rawUrl,
        durationSec: body.song?.durationSec || project.durationSec,
        sourceAssetId: uploadedAsset.id,
        assets: [uploadedAsset, ...project.assets.filter((item) => item.kind !== "audio")],
        analysisJobId: jobId,
        rhythm: {
          ...project.rhythm,
          status: jobId ? "queued" : "idle",
          note: jobId
            ? "YouTube音源を取得しました。サーバーで解析ジョブを開始しています。"
            : "YouTube音源を取得しました。",
        },
      });
    } catch (error) {
      setYoutubeError(error instanceof Error ? error.message : "YouTube音源の取り込みに失敗しました。");
    } finally {
      setYoutubeBusy(false);
    }
  };

  const toggleStemPart = (part: SelectableStemPart) => {
    setInstrumentConfirmed(false);
    setSelectedStemParts((prev) => (prev.includes(part) ? prev.filter((item) => item !== part) : [...prev, part]));
  };

  const confirmInstruments = () => {
    if (selectedStemParts.length === 0) return;
    setInstrumentConfirmed(true);
    updateProject({ confirmedStemParts: selectedStemParts, instrumentConfirmationStatus: "confirmed" });
  };

  const importLyrics = () => {
    const parsed = parseLyrics(project.lyricsText, project.durationSec);
    updateProject({ lyricLines: parsed.lines, sections: parsed.sections });
  };

  const updateLyricTime = (id: string, value: string, field: "startSec" | "endSec") => {
    const parsed = value === "" ? null : Number(value);
    updateProject({
      lyricLines: project.lyricLines.map((line) =>
        line.id === id ? { ...line, [field]: Number.isFinite(parsed) ? parsed : null, alignmentSource: "manual" } : line,
      ),
    });
  };

  const handleAlignLyrics = async () => {
    if (!apiSongIdRef.current) {
      setAlignError("API接続後に実行できます。ログイン状態と音源アップロードを確認してください。");
      return;
    }
    let lines = project.lyricLines;
    let sections = project.sections;
    if (lines.length === 0 && project.lyricsText.trim()) {
      const parsed = parseLyrics(project.lyricsText, project.durationSec);
      lines = parsed.lines;
      sections = parsed.sections;
    }
    if (lines.length === 0) {
      setAlignError("先に歌詞を入力して「セクション候補を作成」を押してください。");
      return;
    }
    setAlignBusy(true);
    setAlignError("");
    setAlignMessage("");
    try {
      const result = await alignLyricsOnServer(apiSongIdRef.current, lines, project.lyricsText, authToken);
      if (!result.ok || !result.lyricLines) {
        setAlignError(result.error ?? "歌詞タイミング推定に失敗しました。");
        return;
      }
      const alignedById = new Map(result.lyricLines.map((line) => [line.id, line]));
      const updatedSections = sections.map((section) => {
        const secLines = section.lyricLineIds
          .map((id) => alignedById.get(id))
          .filter((item): item is NonNullable<typeof item> => Boolean(item && item.startSec !== null));
        if (secLines.length === 0) return section;
        const firstStart = secLines[0].startSec ?? section.startSec;
        const lastEnd = secLines[secLines.length - 1].endSec ?? secLines[secLines.length - 1].startSec ?? section.endSec;
        return { ...section, startSec: firstStart, endSec: Math.max(firstStart + 0.2, lastEnd) };
      });
      updateProject({ lyricLines: result.lyricLines, sections: updatedSections });
      const sourceLabel = result.sourceKind === "vocal_stem" ? "ボーカルstem" : "メイン音源";
      setAlignMessage(
        `${sourceLabel}からタイミング候補を生成しました（一致 ${result.matchedCount ?? 0}行 / 補間 ${result.interpolatedCount ?? 0}行）。歌詞文字列は正本そのまま保持されています。`,
      );
    } finally {
      setAlignBusy(false);
    }
  };

  const addCodeEvent = () => {
    const trimmed = codeName.trim();
    if (!trimmed) return;
    const start = codeStartSec === "" ? null : Number(codeStartSec);
    const end = codeEndSec === "" ? null : Number(codeEndSec);
    updateProject({
      futureCodes: [
        ...project.futureCodes,
        {
          id: `code-${Date.now()}`,
          name: trimmed,
          startSec: Number.isFinite(start) ? start : null,
          endSec: Number.isFinite(end) ? end : null,
          confidence: null,
          source: "user",
        },
      ],
    });
    setCodeName("");
    setCodeStartSec("");
    setCodeEndSec("");
  };

  const adoptCandidates = (chords: ChordCandidate[]) => {
    updateProject({ futureCodes: adoptChordCandidates(project.futureCodes, chords) });
  };

  const deleteCodeEvent = (id: string) => {
    updateProject({ futureCodes: project.futureCodes.filter((c) => c.id !== id) });
  };

  const handleUpdateManualOverrides = (next: ManualRhythmOverrides | null) => {
    updateProject({ manualRhythmOverrides: next });
  };

  const setMeterOverride = (numerator: 3 | 4 | 6, denominator: 4 | 8) => {
    const base: ManualRhythmOverrides = project.manualRhythmOverrides ?? {
      bpmOverride: null,
      beatOffsetMs: 0,
      meterOverride: null,
      note: null,
      updatedAt: new Date().toISOString(),
    };
    updateProject({
      manualRhythmOverrides: {
        ...base,
        meterOverride: { numerator, denominator },
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const startAnalysis = async () => {
    setView("analysis");
    setRetryError("");
    if (apiSongIdRef.current) {
      try {
        const analysis = await requestAnalysisOnServer(apiSongIdRef.current, authToken);
        if (analysis.ok) {
          updateProject({
            analysisJobId: analysis.jobId,
            rhythm: { ...project.rhythm, status: "queued", note: "API解析ジョブを待機キューへ登録しました。" },
          });
          return;
        }
        updateProject({
          rhythm: { ...project.rhythm, status: "failed", note: analysis.error },
        });
        return;
      } catch {
        setApiStatus("offline");
      }
    }
    updateProject({
      rhythm: {
        ...project.rhythm,
        status: "needs_review",
        note: "API未接続のためローカル表示のままです。ログイン後にサーバー解析を実行してください。",
      },
    });
  };

  const handleRetryJob = async () => {
    if (!project.analysisJobId) return;
    setRetryBusy(true);
    setRetryError("");
    try {
      const result = await retryJobOnServer(project.analysisJobId, authToken);
      if (!result.ok) {
        setRetryError(result.error ?? "再試行に失敗しました。");
        return;
      }
      updateProject({
        analysisJobId: result.jobId ?? project.analysisJobId,
        rhythm: { ...project.rhythm, status: "queued", note: "失敗した解析ジョブを再試行キューへ戻しました。" },
      });
    } finally {
      setRetryBusy(false);
    }
  };

  const handlePracticeTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    practiceTouchStartRef.current = event.touches[0]?.clientY ?? null;
  };

  const handlePracticeTouchEnd = (event: React.TouchEvent<HTMLElement>) => {
    const startY = practiceTouchStartRef.current;
    const endY = event.changedTouches[0]?.clientY;
    practiceTouchStartRef.current = null;
    if (startY === null || endY === undefined) return;
    const deltaY = startY - endY;
    if (deltaY > 45) setSettingsOpen(true);
    if (deltaY < -45) setSettingsOpen(false);
  };

  return (
    <div className={`app-shell device-${viewport.deviceProfile} ${view === "practice" ? "practice-shell" : ""}`}>
      {apiStatus === "auth-required" && (
        <AuthGate
          email={auth.email}
          code={auth.code}
          busy={auth.busy}
          error={auth.error}
          onEmailChange={auth.setEmail}
          onCodeChange={auth.setCode}
          onSubmit={() => void auth.login()}
        />
      )}

      {view !== "practice" && (
        <TopBar
          view={view}
          deviceLabel={viewport.deviceLabel}
          rhythm={effectiveRhythm}
          apiStatus={apiStatus}
          loggedIn={Boolean(authToken)}
          onNavigate={setView}
          onLogout={auth.logout}
        />
      )}

      <main className={view === "practice" ? "practice-main" : "main"}>
        {view === "dashboard" && (
          <DashboardView
            project={project}
            effectiveRhythm={effectiveRhythm}
            selectedAsset={selectedAsset}
            apiSongReady={apiSongReady}
            youtubeBusy={youtubeBusy}
            youtubeError={youtubeError}
            apiNotice={apiNotice}
            assetPreviewUrls={assetPreviewUrls}
            selectedStemParts={selectedStemParts}
            instrumentConfirmed={instrumentConfirmed}
            onUpdateProject={updateProject}
            onClearYoutubeError={() => setYoutubeError("")}
            onImportFromYouTube={() => void importFromYouTube()}
            onImportAudio={importAudio}
            onImportAttachment={importAttachment}
            onImportStem={importStem}
            onDeleteAsset={(assetId) => void handleDeleteAsset(assetId)}
            onLoadAssetPreview={handleLoadAssetPreview}
            onToggleStemPart={toggleStemPart}
            onConfirmInstruments={confirmInstruments}
            onStartAnalysis={() => void startAnalysis()}
            onNavigate={setView}
          />
        )}

        {view === "analysis" && (
          <AnalysisView
            project={project}
            effectiveRhythm={effectiveRhythm}
            apiSongReady={apiSongReady}
            retryBusy={retryBusy}
            retryError={retryError}
            onStartAnalysis={() => void startAnalysis()}
            onRetryJob={() => void handleRetryJob()}
            onUpdateManualOverrides={handleUpdateManualOverrides}
            timeline={timeline}
            autoTimeline={autoTimeline}
            currentTime={currentTime}
            onSeekTo={seekTo}
            onUpdateTimeline={(next) => updateProject({ manualTimeline: next })}
          />
        )}

        {view === "practice" && (
          <PracticeView
            project={project}
            effectiveRhythm={effectiveRhythm}
            selectedAsset={selectedAsset}
            audioUrl={audioUrl}
            audioRef={audioRef}
            deviceProfile={viewport.deviceProfile}
            deviceLabel={viewport.deviceLabel}
            orientationMode={viewport.orientationMode}
            effectiveOrientation={viewport.effectiveOrientation}
            isCompactLandscape={viewport.isCompactLandscape}
            settingsOpen={settingsOpen}
            practiceMode={practiceMode}
            clickEnabled={clickEnabled}
            clickVolume={clickVolume}
            countInBeats={countInBeats}
            countInActive={playback.countInActive}
            countInBeat={playback.countInBeat}
            tempoMultiplier={tempoMultiplier}
            keyOffset={keyOffset}
            loopSection={loopSection}
            activeSection={activeSection}
            activeLyric={activeLyric}
            nextLyric={nextLyric}
            activeCode={activeCode}
            nextCode={nextCode}
            currentTime={currentTime}
            isPlaying={isPlaying}
            stemVolumes={stemVolumes}
            stemMuted={stemMuted}
            micStatus={micStatus}
            micLevel={micLevel}
            onSetOrientationMode={viewport.setOrientationMode}
            onSetSettingsOpen={setSettingsOpen}
            onSetPracticeMode={setPracticeMode}
            onToggleClick={() => setClickEnabled((v) => !v)}
            tempoFollowAvailable={tempoFollowAvailable}
            followTempo={followTempo && tempoFollowAvailable}
            onToggleFollowTempo={() => setFollowTempo((v) => !v)}
            onSetClickVolume={setClickVolume}
            onSetCountInBeats={setCountInBeats}
            onSetDemoMeter={setMeterOverride}
            onSetTempoMultiplier={setTempoMultiplier}
            onSetKeyOffset={setKeyOffset}
            onToggleLoopSection={() => setLoopSectionId(loopSection ? "" : (activeSection?.id ?? project.sections[0]?.id ?? ""))}
            onSetStemVolume={(part, v) => {
              setStemMuted((prev) => ({ ...prev, [part]: false }));
              setStemVolumes((prev) => ({ ...prev, [part]: v }));
            }}
            onToggleStemMute={(part) => setStemMuted((prev) => ({ ...prev, [part]: !prev[part] }))}
            stemPartsAvailable={stemPartsAvailable}
            autoStemParts={(project.autoStems ?? []).map((stem) => stem.part).filter((part) => !project.stems.some((s) => s.part === part) && stemPartsAvailable.includes(part))}
            stemPlayback={stemPlaybackOn}
            onToggleStemPlayback={() => setStemPlaybackChoice(!stemPlaybackOn)}
            onToggleMic={() => {
              if (micStatus === "ready") stopMicrophone();
              else void startMicrophone();
            }}
            onSeek={seekTo}
            onTogglePlayback={togglePlayback}
            onAudioLoadedMetadata={(duration) => updateProject({ durationSec: duration })}
            onAudioTimeUpdate={playback.onAudioTimeUpdate}
            onAudioEnded={playback.onAudioEnded}
            onTouchStart={handlePracticeTouchStart}
            onTouchEnd={handlePracticeTouchEnd}
            onNavigate={setView}
          />
        )}

        {view === "lyrics" && (
          <LyricsView
            project={project}
            currentTime={currentTime}
            activeLyricId={activeLyric?.id}
            codeName={codeName}
            codeStartSec={codeStartSec}
            codeEndSec={codeEndSec}
            onSetCodeName={setCodeName}
            onSetCodeStartSec={setCodeStartSec}
            onSetCodeEndSec={setCodeEndSec}
            onUpdateLyricsText={(text) => updateProject({ lyricsText: text })}
            onImportLyrics={importLyrics}
            onUpdateLyricTime={updateLyricTime}
            alignBusy={alignBusy}
            alignMessage={alignMessage}
            alignError={alignError}
            canAlignLyrics={apiSongReady && (project.assets.some((a) => a.kind === "audio") || project.stems.length > 0)}
            onAlignLyrics={() => void handleAlignLyrics()}
            onAddCodeEvent={addCodeEvent}
            onDeleteCodeEvent={deleteCodeEvent}
            onAdoptChordCandidates={adoptCandidates}
            onSeekTo={(sec) => {
              seekTo(sec);
              setView("practice");
            }}
          />
        )}
      </main>
    </div>
  );
}
