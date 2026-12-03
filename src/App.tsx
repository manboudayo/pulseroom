import { useEffect, useMemo, useRef, useState } from "react";
import type { AssetKind, LyricLine, Section, SongProject, TrackAsset } from "./domain/music";
import { restoreProject, toPersistableProject } from "./domain/project-storage";
import { createDemoAnalysis, formatBpm, formatBytes, formatTime } from "./lib/rhythm";

type SectionTemplate = { name: string; kind: Section["kind"]; description: string };

// 数字だけの「1A」ではなく、役割を先に置くことで曲順を読みやすくする。
// 10個を超える場合は、最後の汎用パターンへフォールバックする。
const sectionTemplates: SectionTemplate[] = [
  { name: "イントロ", kind: "intro", description: "曲の導入" },
  { name: "Aメロ 1", kind: "verse", description: "最初の歌メロ" },
  { name: "Aメロ 1'", kind: "verse", description: "Aメロの派生・後半" },
  { name: "Bメロ 1", kind: "prechorus", description: "サビ前の展開" },
  { name: "サビ 1", kind: "chorus", description: "最初のサビ" },
  { name: "間奏", kind: "interlude", description: "歌のないつなぎ" },
  { name: "Aメロ 2", kind: "verse", description: "2回目のAメロ" },
  { name: "Cメロ", kind: "bridge", description: "中間部の別展開" },
  { name: "ラスサビ", kind: "chorus", description: "最後のサビ" },
  { name: "アウトロ", kind: "outro", description: "曲の終わり" },
];

const sectionColors = ["#59d4c7", "#6ea8ff", "#b78cff", "#ffb95e", "#ff7d8d", "#70e3a0", "#f39bd3", "#8bc7d9", "#f4d35e", "#aab7c4"];
const STORAGE_KEY = "pulseroom:demo-song:v2";
const selectableStemParts = [
  ["vocal", "ボーカル"],
  ["drums", "ドラム"],
  ["bass", "ベース"],
  ["guitar", "ギター"],
  ["piano", "ピアノ"],
  ["synth", "シンセ"],
  ["strings", "ストリングス"],
  ["other", "その他"],
] as const;
type SelectableStemPart = typeof selectableStemParts[number][0];
type PendingUpload = { localId: string; file: File; kind: AssetKind; part?: SelectableStemPart };
// Production uses same-origin /api; Vite proxies that route to the local API in development.
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";
const AUTH_TOKEN_KEY = "pulseroom:auth-token";
const CLIENT_PROJECT_ID_KEY = "pulseroom:client-project-id";
const API_SONG_ID_KEY = "pulseroom:api-song-id";

function stableClientProjectId(): string {
  const stored = localStorage.getItem(CLIENT_PROJECT_ID_KEY);
  if (stored) return stored;
  const created = globalThis.crypto?.randomUUID?.() ?? `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(CLIENT_PROJECT_ID_KEY, created);
  return created;
}

function apiHeaders(token: string | null, json = false): Record<string, string> {
  return { ...(json ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

function sectionKindLabel(kind: Section["kind"]): string {
  const labels: Record<Section["kind"], string> = { intro: "導入", verse: "歌メロ", prechorus: "サビ前", chorus: "サビ", bridge: "展開部", interlude: "間奏", outro: "終奏", unknown: "未分類" };
  return labels[kind];
}

function sectionTemplateFor(index: number): SectionTemplate {
  return sectionTemplates[index] ?? { name: `展開 ${index + 1}`, kind: "unknown", description: "未分類の展開" };
}

function makeProject(): SongProject {
  const rhythm = createDemoAnalysis();
  const lyricsText = "（デモ）イントロ\n\n（デモ）Aメロの歌詞 1\n（デモ）Aメロの歌詞 2\n\n（デモ）Aメロ 1' の歌詞\n\n（デモ）Bメロの歌詞\n\n（デモ）サビの歌詞 1\n（デモ）サビの歌詞 2\n\n（デモ）間奏\n\n（デモ）Aメロ 2 の歌詞\n\n（デモ）Cメロの歌詞\n\n（デモ）ラスサビの歌詞\n\n（デモ）アウトロ";
  const parsedLyrics = parseLyrics(lyricsText, rhythm.durationSec);
  const demoLines = parsedLyrics.lines.map((line) => {
    const section = parsedLyrics.sections.find((candidate) => candidate.lyricLineIds.includes(line.id));
    return { ...line, startSec: section?.startSec ?? 0, endSec: section?.endSec ?? rhythm.durationSec };
  });
  return {
    id: "demo-song",
    title: "デモ曲 — 高精度リズム解析",
    artist: "PulseRoom",
    youtubeUrl: "",
    durationSec: rhythm.durationSec,
    sourceAssetId: null,
    assets: [],
    stems: [],
    lyricsText,
    lyricLines: demoLines,
    sections: parsedLyrics.sections,
    rhythm,
    futureCodes: [],
    analysisJobId: null,
    updatedAt: new Date().toISOString(),
  };
}

function parseLyrics(text: string, durationSec: number): { lines: LyricLine[]; sections: Section[] } {
  const paragraphs = text.split(/\n\s*\n/).map((part) => part.split("\n").map((line) => line.trim()).filter(Boolean)).filter((part) => part.length > 0);
  const totalLines = paragraphs.reduce((sum, part) => sum + part.length, 0);
  let lineIndex = 0;
  const lines: LyricLine[] = [];
  const sections: Section[] = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const sectionStart = totalLines ? (lineIndex / totalLines) * durationSec : 0;
    const sectionEnd = totalLines ? ((lineIndex + paragraph.length) / totalLines) * durationSec : durationSec;
    const lyricLineIds: string[] = [];
    paragraph.forEach((lineText) => {
      const id = `lyric-${lineIndex + 1}`;
      lyricLineIds.push(id);
      lines.push({ id, text: lineText, startSec: null, endSec: null, startSample: null, endSample: null, confidence: null });
      lineIndex += 1;
    });
    const template = sectionTemplateFor(paragraphIndex);
    sections.push({ id: `section-${paragraphIndex + 1}`, name: template.name, startSec: sectionStart, endSec: sectionEnd, kind: template.kind, lyricLineIds });
  });
  return { lines, sections };
}

function statusLabel(status: SongProject["rhythm"]["status"]): string {
  return status === "ready" ? "解析済み" : status === "analyzing" ? "解析中" : status === "queued" ? "待機中" : status === "failed" ? "失敗" : "要確認";
}

function assetKindLabel(kind: AssetKind): string {
  const labels: Record<AssetKind, string> = { audio: "音源", image: "画像", lyrics: "歌詞", analysis: "解析JSON", other: "資料" };
  return labels[kind];
}

function stemPartLabel(part: string): string {
  const labels: Record<string, string> = { vocal: "ボーカル", drums: "ドラム", bass: "ベース", guitar: "ギター", piano: "ピアノ", synth: "シンセ", strings: "ストリングス", other: "その他" };
  return labels[part] ?? part;
}

export default function App() {
  const [project, setProject] = useState<SongProject>(() => {
    const fresh = makeProject();
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) return fresh;
      return restoreProject(JSON.parse(stored) as unknown, fresh);
    } catch {
      return fresh;
    }
  });
  const [apiStatus, setApiStatus] = useState<"offline" | "connected" | "auth-required">("offline");
  const [authToken, setAuthToken] = useState<string | null>(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [authEmail, setAuthEmail] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeError, setYoutubeError] = useState("");
  const clientProjectIdRef = useRef(stableClientProjectId());
  const apiSongIdRef = useRef<string | null>(localStorage.getItem(API_SONG_ID_KEY));
  const apiCreateInFlightRef = useRef<Promise<string | null> | null>(null);
  const [apiSongReady, setApiSongReady] = useState(false);
  const pendingUploadsRef = useRef<PendingUpload[]>([]);
  const [pendingUploadVersion, setPendingUploadVersion] = useState(0);
  const uploadInFlightRef = useRef(false);
  const [view, setView] = useState<"dashboard" | "analysis" | "practice" | "lyrics">("dashboard");
  const [clickEnabled, setClickEnabled] = useState(true);
  const [clickVolume, setClickVolume] = useState(0.28);
  const [countInBeats, setCountInBeats] = useState<0 | 4 | 8>(4);
  const [countInActive, setCountInActive] = useState(false);
  const [countInBeat, setCountInBeat] = useState(0);
  const [tempoMultiplier, setTempoMultiplier] = useState(1);
  const [loopSectionId, setLoopSectionId] = useState<string>("");
  const [codeName, setCodeName] = useState("");
  const [codeStartSec, setCodeStartSec] = useState("");
  const [codeEndSec, setCodeEndSec] = useState("");
  const [practiceMode, setPracticeMode] = useState<"lyrics" | "code" | "both">("both");
  const [keyOffset, setKeyOffset] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [stemVolumes, setStemVolumes] = useState<Record<string, number>>({ vocal: 1, drums: 1, bass: 1, guitar: 1, piano: 1, synth: 1, strings: 1, other: 1 });
  const [stemUrls, setStemUrls] = useState<Record<string, string>>({});
  const [selectedStemParts, setSelectedStemParts] = useState<SelectableStemPart[]>(() => (project.confirmedStemParts?.filter((part) => part !== "mix") as SelectableStemPart[] | undefined) ?? ["vocal", "drums", "bass", "guitar", "piano", "synth", "strings"]);
  const [instrumentConfirmed, setInstrumentConfirmed] = useState(project.instrumentConfirmationStatus === "confirmed");
  const [liveFollowEnabled, setLiveFollowEnabled] = useState(false);
  const [micStatus, setMicStatus] = useState<"off" | "requesting" | "ready" | "error">("off");
  const [micLevel, setMicLevel] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlayingDemo, setIsPlayingDemo] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stemAudioRef = useRef<Record<string, HTMLAudioElement>>({});
  const audioContextRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micFrameRef = useRef<number | null>(null);
  const lastBeatRef = useRef(-1);
  const practiceTouchStartRef = useRef<number | null>(null);

  const updateProject = (patch: Partial<SongProject>) => setProject((prev) => ({ ...prev, ...patch, updatedAt: new Date().toISOString() }));
  useEffect(() => {
    try {
      const persistable = toPersistableProject(project);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable));
    } catch {
      // Storageが使えない環境でも、画面内の練習機能は継続する。
    }
  }, [project]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const syncToApi = async () => {
      try {
        const healthResponse = await fetch(`${API_BASE_URL}/api/health`, { signal: controller.signal });
        if (!healthResponse.ok) throw new Error("API unavailable");
        const health = await healthResponse.json() as { auth?: string };
        if (health.auth === "allowlist" && !authToken) {
          if (!cancelled) setApiStatus("auth-required");
          return;
        }
        const payload = {
          clientProjectId: clientProjectIdRef.current,
          title: project.title,
          artist: project.artist,
          youtubeUrl: project.youtubeUrl,
          durationSec: project.durationSec,
          lyricsText: project.lyricsText,
          sections: project.sections,
          lyricLines: project.lyricLines,
          futureCodes: project.futureCodes,
          rhythm: project.rhythm,
          confirmedStemParts: project.confirmedStemParts ?? [],
          instrumentConfirmationStatus: project.instrumentConfirmationStatus ?? "pending",
        };
        if (!apiSongIdRef.current) {
          const listResponse = await fetch(`${API_BASE_URL}/api/songs`, { headers: apiHeaders(authToken), signal: controller.signal });
          if (listResponse.ok) {
            const listed = await listResponse.json() as { songs?: Array<{ id?: string; clientProjectId?: string | null }> };
            const existing = listed.songs?.find((song) => song.clientProjectId === clientProjectIdRef.current);
            if (existing?.id) apiSongIdRef.current = existing.id;
          }
        }
        if (!apiSongIdRef.current) {
          if (!apiCreateInFlightRef.current) {
            apiCreateInFlightRef.current = fetch(`${API_BASE_URL}/api/songs`, { method: "POST", headers: apiHeaders(authToken, true), body: JSON.stringify(payload) })
              .then(async (createdResponse) => {
                if (!createdResponse.ok) throw new Error("API create failed");
                const created = await createdResponse.json() as { song?: { id?: string } };
                return created.song?.id ?? null;
              })
              .finally(() => { apiCreateInFlightRef.current = null; });
          }
          const createdId = await apiCreateInFlightRef.current;
          if (createdId && !cancelled) {
            apiSongIdRef.current = createdId;
            localStorage.setItem(API_SONG_ID_KEY, createdId);
            setApiSongReady(true);
          }
        } else {
          localStorage.setItem(API_SONG_ID_KEY, apiSongIdRef.current);
          const patchResponse = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}`, { method: "PATCH", headers: apiHeaders(authToken, true), body: JSON.stringify(payload), signal: controller.signal });
          if (!patchResponse.ok) throw new Error("API sync failed");
        }
        if (!cancelled) {
          setApiSongReady(Boolean(apiSongIdRef.current));
          setApiStatus("connected");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (!cancelled) setApiStatus((current) => current === "auth-required" ? current : "offline");
      }
    };
    void syncToApi();
    return () => { cancelled = true; controller.abort(); };
  }, [project, authToken]);

  useEffect(() => {
    if (!authToken || !apiSongIdRef.current || !project.analysisJobId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/api/jobs/${project.analysisJobId}`, { headers: apiHeaders(authToken), signal: controller.signal });
        if (!response.ok) throw new Error("analysis job unavailable");
        const body = await response.json() as { job?: { status?: string; progress?: number; error?: string | null } };
        const status = body.job?.status;
        const rhythmStatus = status === "queued" ? "queued" : status === "running" ? "analyzing" : status === "succeeded" ? "needs_review" : status === "failed" || status === "superseded" ? "failed" : null;
        setProject((current) => ({ ...current, rhythm: rhythmStatus ? { ...current.rhythm, status: rhythmStatus, note: status === "failed" ? `解析に失敗しました: ${body.job?.error ?? "unknown_error"}` : `API解析ジョブ ${body.job?.progress ?? 0}%` } : current.rhythm, updatedAt: new Date().toISOString() }));
        if (status === "succeeded") {
          const songResponse = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}`, { headers: apiHeaders(authToken), signal: controller.signal });
          if (songResponse.ok) {
            const songBody = await songResponse.json() as { song?: { rhythm?: SongProject["rhythm"] | null; durationSec?: number } };
            if (songBody.song?.rhythm) setProject((current) => ({ ...current, durationSec: songBody.song?.durationSec ?? current.durationSec, rhythm: songBody.song?.rhythm ?? current.rhythm, updatedAt: new Date().toISOString() }));
          }
          return;
        }
        if (status === "failed" || status === "superseded") return;
        timer = window.setTimeout(() => void poll(), 1000);
      } catch (error) {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [authToken, project.analysisJobId]);

  useEffect(() => {
    if (!authToken || !apiSongReady || !apiSongIdRef.current || uploadInFlightRef.current || pendingUploadsRef.current.length === 0) return;
    const controller = new AbortController();
    const queued = pendingUploadsRef.current.splice(0);
    uploadInFlightRef.current = true;
    const upload = async () => {
      const failed: PendingUpload[] = [];
      for (const item of queued) {
        try {
          const headers = { ...apiHeaders(authToken), "content-type": item.file.type || "application/octet-stream", "x-asset-kind": item.kind, "x-file-name": item.file.name, ...(item.part ? { "x-stem-part": item.part } : {}) };
          const response = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/assets`, { method: "POST", headers, body: item.file, signal: controller.signal });
          if (!response.ok) throw new Error("asset upload failed");
          const body = await response.json() as { asset?: TrackAsset & { part?: SelectableStemPart } };
          const uploadedAsset = body.asset;
          if (!uploadedAsset?.id) throw new Error("asset response invalid");
          let playbackUrl: string | undefined;
          const urlResponse = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/assets/${uploadedAsset.id}/url`, { headers: apiHeaders(authToken), signal: controller.signal });
          if (urlResponse.ok) {
            const urlBody = await urlResponse.json() as { url?: string };
            playbackUrl = urlBody.url;
          }
          const part = item.part;
          if (part && playbackUrl) setStemUrls((current) => ({ ...current, [part]: playbackUrl }));
          setProject((current) => {
            if (part) {
              const local = current.stems.find((asset) => asset.id === item.localId);
              return { ...current, stems: current.stems.map((asset) => asset.id === item.localId ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl, part, kind: "audio" as const } : asset), updatedAt: new Date().toISOString() };
            }
            const local = current.assets.find((asset) => asset.id === item.localId);
            return { ...current, assets: current.assets.map((asset) => asset.id === item.localId ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl } : asset), sourceAssetId: current.sourceAssetId === item.localId ? uploadedAsset.id : current.sourceAssetId, updatedAt: new Date().toISOString() };
          });
        } catch {
          if (!controller.signal.aborted) failed.push(item);
        }
      }
      if (failed.length > 0 && !controller.signal.aborted) setApiStatus("offline");
      if (failed.length > 0) pendingUploadsRef.current.unshift(...failed);
      uploadInFlightRef.current = false;
    };
    void upload();
    return () => { controller.abort(); uploadInFlightRef.current = false; };
  }, [apiSongReady, authToken, pendingUploadVersion]);

  const login = async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/login`, { method: "POST", headers: apiHeaders(null, true), body: JSON.stringify({ email: authEmail, code: authCode }) });
      const body = await response.json() as { token?: string; error?: string };
      if (!response.ok || !body.token) throw new Error(body.error === "invalid_login" ? "メールアドレスまたはログインコードが違います。" : "ログインAPIに接続できません。");
      localStorage.setItem(AUTH_TOKEN_KEY, body.token);
      setAuthToken(body.token);
      setApiStatus("offline");
      setAuthCode("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "ログインに失敗しました。");
    } finally {
      setAuthBusy(false);
    }
  };

  const logout = () => {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    setAuthToken(null);
    setApiStatus("auth-required");
    apiSongIdRef.current = null;
  };

  const selectedAsset = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const currentBeat = useMemo(() => project.rhythm.beatGrid.reduce((last, beat, index) => beat.timeSec <= currentTime ? index : last, -1), [currentTime, project.rhythm.beatGrid]);
  const sectionIndexForLyric = (lyricId: string) => project.sections.findIndex((section) => section.lyricLineIds.includes(lyricId));
  const loopSection = project.sections.find((section) => section.id === loopSectionId);
  const activeSection = project.sections.find((section) => currentTime >= section.startSec && currentTime < section.endSec);
  const activeLyric = project.lyricLines.find((line) => line.startSec !== null && currentTime >= line.startSec && (line.endSec === null || currentTime < line.endSec));
  const activeCode = project.futureCodes.find((code) => code.startSec !== null && currentTime >= code.startSec && (code.endSec === null || currentTime < code.endSec));

  const stopMicrophone = () => {
    if (micFrameRef.current !== null) cancelAnimationFrame(micFrameRef.current);
    micFrameRef.current = null;
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    micAnalyserRef.current = null;
    setMicLevel(0);
    setMicStatus("off");
  };

  const startMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicStatus("error");
      return;
    }
    setMicStatus("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error("AudioContext unavailable");
      const context = audioContextRef.current ?? new AudioContextClass();
      audioContextRef.current = context;
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      micStreamRef.current = stream;
      micAnalyserRef.current = analyser;
      setMicStatus("ready");
      const data = new Uint8Array(analyser.fftSize);
      const sample = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) { const centered = (value - 128) / 128; sum += centered * centered; }
        setMicLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
        micFrameRef.current = requestAnimationFrame(sample);
      };
      sample();
    } catch {
      stopMicrophone();
      setMicStatus("error");
    }
  };

  useEffect(() => () => stopMicrophone(), []);

  useEffect(() => {
    Object.entries(stemUrls).forEach(([part, url]) => {
      const existing = stemAudioRef.current[part];
      if (!existing || existing.src !== url) {
        existing?.pause();
        const audio = new Audio(url);
        audio.preload = "auto";
        audio.volume = stemVolumes[part] ?? 1;
        stemAudioRef.current[part] = audio;
      }
    });
    Object.entries(stemVolumes).forEach(([part, volume]) => {
      const audio = stemAudioRef.current[part];
      if (audio) audio.volume = volume;
    });
  }, [stemUrls, stemVolumes]);

  const playClick = () => {
    const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = audioContextRef.current ?? new AudioContextClass();
    audioContextRef.current = context;
    void context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 1047;
    gain.gain.setValueAtTime(clickVolume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.075);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.08);
  };

  useEffect(() => {
    if (!clickEnabled || currentBeat < 0 || currentBeat === lastBeatRef.current) return;
    lastBeatRef.current = currentBeat;
    playClick();
  }, [clickEnabled, currentBeat]);

  const beatDurationSec = 60 / Math.max(1, project.rhythm.globalBpm * tempoMultiplier);

  useEffect(() => {
    if (!isPlayingDemo || countInActive) return;
    const timer = window.setInterval(() => setCurrentTime((value) => {
      const next = value + 0.05 * tempoMultiplier;
      if (loopSection && next >= loopSection.endSec) return loopSection.startSec;
      if (next >= project.durationSec) {
        setIsPlayingDemo(false);
        return project.durationSec;
      }
      return next;
    }), 50);
    return () => window.clearInterval(timer);
  }, [isPlayingDemo, countInActive, loopSection, project.durationSec, tempoMultiplier]);

  useEffect(() => {
    if (!isPlayingDemo || !countInActive) return;
    if (clickEnabled) playClick();
    setCountInBeat(1);
    const timer = window.setInterval(() => {
      setCountInBeat((value) => {
        if (value >= countInBeats) {
          setCountInActive(false);
          setCurrentTime(0);
          if (audioRef.current) {
            void audioRef.current.play();
            setIsPlayingDemo(false);
          } else {
            Object.values(stemAudioRef.current).forEach((audio) => void audio.play());
          }
          return 0;
        }
        if (clickEnabled) playClick();
        return value + 1;
      });
    }, beatDurationSec * 1000);
    return () => window.clearInterval(timer);
  }, [isPlayingDemo, countInActive, countInBeats, beatDurationSec, clickEnabled]);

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

  const startAnalysis = () => {
    const localJobId = `job-${Date.now()}`;
    updateProject({ analysisJobId: localJobId, rhythm: { ...project.rhythm, status: "queued", note: "解析ジョブを準備しています。全体ミックスと全利用可能ステムを入力として使用します。" } });
    if (apiSongIdRef.current && authToken) {
      void fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/analysis`, { method: "POST", headers: apiHeaders(authToken, true), body: JSON.stringify({ source: "full-mix-and-confirmed-stems", confirmedStemParts: project.confirmedStemParts ?? [] }) })
        .then(async (response) => {
          const body = await response.json() as { job?: { id?: string; status?: string }; message?: string };
          if (!response.ok) throw new Error(body.message ?? (response.status === 409 ? "解析前に音源ファイルまたはYouTube音源を取り込んでください" : "API解析ジョブを作成できませんでした。"));
          updateProject({ analysisJobId: body.job?.id ?? localJobId, rhythm: { ...project.rhythm, status: "queued", note: "API解析ジョブを受け付けました。全体ミックスと確認済みステムを統合して処理します。" } });
        })
        .catch((error) => {
          updateProject({ rhythm: { ...project.rhythm, status: "failed", note: error instanceof Error ? error.message : "API解析ジョブを作成できませんでした。接続状態を確認してください。" } });
        });
      return;
    }
    window.setTimeout(() => updateProject({ rhythm: { ...project.rhythm, status: "analyzing", note: "10秒窓を重複させ、複数楽器・複数帯域のオンセット合意を計算しています。" } }), 350);
    window.setTimeout(() => updateProject({ rhythm: { ...createDemoAnalysis(project.durationSec, project.rhythm.globalBpm, project.rhythm.sampleRate), status: "needs_review", note: "デモ解析結果です。API接続時はサーバー解析ジョブの実測値を取り込みます。" } }), 1100);
  };

  const importFromYouTube = async () => {
    const url = project.youtubeUrl.trim();
    if (!url || !authToken || !apiSongIdRef.current || !apiSongReady || youtubeBusy) return;
    setYoutubeBusy(true);
    setYoutubeError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/youtube`, { method: "POST", headers: apiHeaders(authToken, true), body: JSON.stringify({ url }) });
      const body = await response.json() as { asset?: TrackAsset; song?: { youtubeUrl?: string }; message?: string };
      if (!response.ok || !body.asset?.id) throw new Error(body.message ?? "YouTube音源の取得に失敗しました。");
      const urlResponse = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/assets/${body.asset.id}/url`, { headers: apiHeaders(authToken) });
      if (!urlResponse.ok) throw new Error("取得音源の再生URLを作成できませんでした。");
      const urlBody = await urlResponse.json() as { url?: string };
      const asset = { ...body.asset, localUrl: urlBody.url };
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(urlBody.url ?? null);
      updateProject({ youtubeUrl: body.song?.youtubeUrl ?? url, assets: [...project.assets, asset], sourceAssetId: asset.id });
    } catch (error) {
      setYoutubeError(error instanceof Error ? error.message : "YouTube音源の取得に失敗しました。");
    } finally {
      setYoutubeBusy(false);
    }
  };

  const setDemoMeter = (numerator: 3 | 4 | 6, denominator: 4 | 8) => {
    updateProject({ rhythm: { ...createDemoAnalysis(project.durationSec, project.rhythm.globalBpm, project.rhythm.sampleRate, numerator, denominator), status: "needs_review", note: "デモ拍子を切り替えました。実音源では解析結果から拍子候補を提示し、ユーザーが確認できるようにします。" } });
    setCurrentTime(0);
    setIsPlayingDemo(false);
    setCountInActive(false);
  };

  const queueUpload = (item: PendingUpload) => {
    if (!pendingUploadsRef.current.some((queued) => queued.localId === item.localId)) pendingUploadsRef.current.push(item);
    setPendingUploadVersion((value) => value + 1);
  };

  const importAudio = (file: File) => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const localUrl = URL.createObjectURL(file);
    setAudioUrl(localUrl);
    const asset = { id: `asset-${Date.now()}`, name: file.name, kind: "audio" as AssetKind, mimeType: file.type || "audio/*", bytes: file.size, localUrl };
    updateProject({ assets: [...project.assets, asset], sourceAssetId: asset.id });
    queueUpload({ localId: asset.id, file, kind: "audio" });
  };

  const importStem = (part: SelectableStemPart, file: File) => {
    const localUrl = URL.createObjectURL(file);
    const stem = { id: `stem-${Date.now()}-${part}`, name: file.name, kind: "audio" as const, mimeType: file.type || "audio/*", bytes: file.size, localUrl, part };
    setStemUrls((current) => ({ ...current, [part]: localUrl }));
    updateProject({ stems: [...project.stems.filter((item) => item.part !== part), stem] });
    queueUpload({ localId: stem.id, file, kind: "audio", part });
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
    queueUpload({ localId: asset.id, file, kind });
  };

  const seekPlayback = (time: number) => {
    const next = Math.max(0, Math.min(project.durationSec, time));
    setCurrentTime(next);
    if (audioRef.current) audioRef.current.currentTime = next;
    Object.values(stemAudioRef.current).forEach((audio) => { audio.currentTime = next; });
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

  const togglePlayback = () => {
    const stemTracks = Object.values(stemAudioRef.current);
    if (audioRef.current) {
      if (audioRef.current.paused) {
        if (countInBeats > 0 && currentTime === 0) {
          setCountInActive(true);
          setCountInBeat(0);
          setIsPlayingDemo(true);
        } else {
          seekPlayback(currentTime);
          stemTracks.forEach((audio) => { void audio.play(); });
          void audioRef.current.play();
        }
      } else {
        audioRef.current.pause();
        stemTracks.forEach((audio) => audio.pause());
        setCountInActive(false);
        setIsPlayingDemo(false);
      }
    } else if (stemTracks.length > 0) {
      if (isPlayingDemo) {
        stemTracks.forEach((audio) => audio.pause());
        setCountInActive(false);
        setIsPlayingDemo(false);
      } else {
        setCountInActive(countInBeats > 0 && currentTime === 0);
        setCountInBeat(0);
        seekPlayback(currentTime);
        stemTracks.forEach((audio) => { if (countInBeats === 0 || currentTime > 0) void audio.play(); });
        setIsPlayingDemo(true);
      }
    } else if (isPlayingDemo) {
      setCountInActive(false);
      setCountInBeat(0);
      setIsPlayingDemo(false);
    } else {
      setCountInActive(countInBeats > 0 && currentTime === 0);
      setCountInBeat(0);
      setIsPlayingDemo(true);
    }
  };

  const handlePracticeTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    practiceTouchStartRef.current = event.touches[0]?.clientY ?? null;
  };

  const handlePracticeTouchEnd = (event: React.TouchEvent<HTMLElement>) => {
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
      <header className="topbar">
        <div className="brand"><span className="brand-pulse">◌</span><div><strong>PulseRoom</strong><small>音楽練習ワークベンチ</small></div></div>
        <div className="access-pill"><span className="status-dot" /> 仲間内限定 · {apiStatus === "connected" ? "API接続済み" : apiStatus === "auth-required" ? "認証待ち" : "ローカル動作"}{authToken && <button className="tiny-button" onClick={logout}>ログアウト</button>}</div>
      </header>
      <nav className="nav-tabs" aria-label="画面"><button className={view === "dashboard" ? "active" : ""} onClick={() => setView("dashboard")}>曲ライブラリ</button><button className={view === "analysis" ? "active" : ""} onClick={() => setView("analysis")}>解析ワークスペース</button><button className={view === "practice" ? "active" : ""} onClick={() => setView("practice")}>練習プレイヤー</button><button className={view === "lyrics" ? "active" : ""} onClick={() => setView("lyrics")}>歌詞・セクション</button></nav>

      <main className="main-content">
        {apiStatus === "auth-required" && <section className="panel auth-panel"><div className="panel-heading"><div><p className="kicker">PRIVATE ACCESS</p><h2>PulseRoomにログイン</h2></div><span className="badge review">認証が必要</span></div><p className="muted">許可されたメールアドレスと、管理者から受け取ったログインコードを入力してください。認証前もローカル練習画面は利用できますが、API保存はログイン後に有効になります。</p><div className="auth-form"><label className="field-label">メールアドレス<input type="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" /></label><label className="field-label">ログインコード<input type="text" inputMode="text" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={authCode} onChange={(event) => setAuthCode(event.target.value)} placeholder="管理者から届いたコード" autoComplete="one-time-code" /></label><button className="primary" disabled={authBusy || !authEmail || !authCode} onClick={() => void login()}>{authBusy ? "確認中…" : "ログイン"}</button></div>{authError && <p className="error-text">{authError}</p>}<p className="hint">現在は開発用コード方式です。本番ではメール送信またはOAuthへ置き換えます。</p></section>}
        <section className="hero"><div><p className="kicker">PRECISION PRACTICE / 10-SECOND CHECKS</p><h1>{project.title}</h1><p className="muted">ドラム単独ではなく、音源全体の合意から拍を推定。BPMは整数に丸めず、{project.rhythm.sampleRate.toLocaleString()}Hzのサンプル位置で保持します。</p></div><div className="hero-metric"><span>推定BPM</span><strong>{formatBpm(project.rhythm.globalBpm)}</strong><small>小数テンポ · {project.rhythm.meter.numerator}/{project.rhythm.meter.denominator}</small></div></section>

        {view === "dashboard" && <div className="workspace-grid"><section className="panel"><div className="panel-heading"><div><p className="kicker">SOURCE</p><h2>曲を登録</h2></div><span className="badge neutral">仮完成版</span></div><label className="field-label">YouTube URL<input value={project.youtubeUrl} onChange={(event) => { setYoutubeError(""); updateProject({ youtubeUrl: event.target.value }); }} placeholder="https://www.youtube.com/watch?v=..." /></label><div className="youtube-import-row"><button className="secondary" disabled={!apiSongReady || youtubeBusy || !project.youtubeUrl.trim()} onClick={() => void importFromYouTube()}>{youtubeBusy ? "取得中…" : "YouTubeから取り込む"}</button>{!apiSongReady && <small>ログイン後、API接続が完了すると取得できます。</small>}</div>{youtubeError && <p className="error-text">{youtubeError}</p>}<label className="field-label">音源ファイル（WAV / MP3 / M4A）<input type="file" accept="audio/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) importAudio(file); }} /></label>{selectedAsset && <div className="file-row"><span className="file-icon">♫</span><div><strong>{selectedAsset.name}</strong><small>{formatBytes(selectedAsset.bytes)} · ブラウザ試聴可能</small></div></div>}<label className="field-label">曲の資料（PNG / JPG / 歌詞 / JSON / PDF等）<input type="file" accept="image/*,.txt,.md,.json,.pdf" multiple onChange={(event) => { Array.from(event.target.files ?? []).forEach(importAttachment); event.currentTarget.value = ""; }} /></label><div className="instrument-check-card"><strong>この曲に入っている楽器を確認</strong><p>自動分離や解析の前に、実際の曲に含まれるパートを確認してください。選択したパートだけをステム登録・将来の分離対象にします。</p><div className="instrument-checks">{selectableStemParts.map(([part, label]) => <label key={part}><input type="checkbox" checked={selectedStemParts.includes(part)} onChange={() => { setSelectedStemParts((current) => { const next = current.includes(part) ? current.filter((item) => item !== part) : [...current, part]; updateProject({ confirmedStemParts: next, instrumentConfirmationStatus: "pending" }); return next; }); setInstrumentConfirmed(false); }} /><span>{label}</span></label>)}</div><button className="secondary" disabled={selectedStemParts.length === 0} onClick={() => { setInstrumentConfirmed(true); updateProject({ confirmedStemParts: selectedStemParts, instrumentConfirmationStatus: "confirmed" }); }}>{instrumentConfirmed ? "編成を確認済み" : "この編成で確定"}</button></div>{instrumentConfirmed && <div className="stem-upload-grid"><strong>確認済みパートのステム音源（任意）</strong>{selectableStemParts.filter(([part]) => selectedStemParts.includes(part)).map(([part, label]) => <label key={part}><span>{label}</span><input type="file" accept="audio/*" onChange={(event) => { const file = event.target.files?.[0]; if (file) importStem(part, file); }} />{project.stems.find((stem) => stem.part === part) && <small>登録済み</small>}</label>)}</div>}<div className="asset-list">{project.assets.filter((asset) => asset.id !== project.sourceAssetId).map((asset) => <div className="asset-row" key={asset.id}><span className="asset-kind">{assetKindLabel(asset.kind)}</span><strong>{asset.name}</strong><small>{formatBytes(asset.bytes)}</small></div>)}</div><div className="button-row"><button className="primary" onClick={startAnalysis}>解析を開始</button><button className="secondary" onClick={() => setView("analysis")}>解析状態を見る</button></div><div className="quick-actions"><strong>次に触る</strong><button onClick={() => setView("practice")}>▶ 練習プレイヤーを開く</button><button onClick={() => setView("lyrics")}>歌詞・セクションを編集</button></div><p className="hint">音源・資料は曲単位で管理する前提です。重いステム分離・文字起こしは進捗を持つ解析ジョブへ接続します。</p></section><section className="panel panel-accent"><div className="panel-heading"><div><p className="kicker">RHYTHM QUALITY</p><h2>クリック検証</h2></div><span className={`badge ${project.rhythm.status === "needs_review" ? "review" : "good"}`}>{statusLabel(project.rhythm.status)}</span></div><div className="quality-number"><strong>{project.rhythm.overallMedianDeviationMs?.toFixed(3) ?? "—"}</strong><span>ms · 全体中央値</span></div><div className="metric-grid"><div><span>最大偏差</span><strong>{project.rhythm.overallMaxDeviationMs?.toFixed(3) ?? "—"} ms</strong></div><div><span>検証窓</span><strong>10秒ごと</strong></div><div><span>クリック</span><strong>アクセントなし</strong></div><div><span>時刻分解能</span><strong>{(project.rhythm.timeResolutionSec * 1000).toFixed(4)} ms</strong></div></div><button className="link-button" onClick={() => setView("analysis")}>10秒窓の内訳を確認 →</button></section></div>}

        {view === "analysis" && <section className="analysis-layout"><section className="panel"><div className="panel-heading"><div><p className="kicker">ANALYSIS JOB</p><h2>全音源からリズムを検証</h2></div><span className={`badge ${project.rhythm.status === "needs_review" ? "review" : "good"}`}>{statusLabel(project.rhythm.status)}</span></div><div className="analysis-strip"><div><span>対象ソース</span><strong>全体ミックス + 全ステム</strong></div><div><span>BPM保持</span><strong>{formatBpm(project.rhythm.globalBpm)}（丸めなし）</strong></div><div><span>窓の間隔</span><strong>10.000秒</strong></div></div><p className="muted">スネアだけに依存せず、低域・中域・高域、ボーカル、ベース、ギター、ピアノ、ドラム、全体ミックスの候補を統合します。ドラムがない区間は前後の拍グリッドで継続し、検証不能な区間は「要確認」として残します。</p><div className="progress-bar"><span style={{ width: project.rhythm.status === "analyzing" ? "58%" : project.rhythm.status === "queued" ? "14%" : "100%" }} /></div><p className="hint">{project.rhythm.note}</p><button className="primary" onClick={startAnalysis}>解析を再実行</button></section><section className="panel"><div className="panel-heading"><div><p className="kicker">10-SECOND WINDOWS</p><h2>ズレの内訳</h2></div><span className="badge neutral">{project.rhythm.windows.length} windows</span></div><div className="window-list">{project.rhythm.windows.slice(0, 18).map((window) => <div className="window-row" key={window.startSec}><div className="window-time">{formatTime(window.startSec)}<small>– {formatTime(window.endSec)}</small></div><div className="window-bar"><span className={window.status} style={{ width: `${Math.min(100, (window.p95DeviationMs ?? 0) * 8 + 5)}%` }} /></div><div className={`window-status ${window.status}`}>{window.medianDeviationMs?.toFixed(3) ?? "—"} ms</div></div>)}</div><div className="legend"><span><i className="dot pass" /> pass ≤ 5ms</span><span><i className="dot review" /> review</span><span><i className="dot insufficient" /> insufficient</span></div></section></section>}

        {view === "practice" && <section className={`practice-screen ${settingsOpen ? "settings-open" : ""} ${orientation}`} onTouchStart={handlePracticeTouchStart} onTouchEnd={handlePracticeTouchEnd}><header className="practice-header"><button className="practice-back" onClick={() => setView("dashboard")}>← 戻る</button><div className="practice-title"><strong>{project.title}</strong><small>{project.artist}</small></div><div className="practice-header-actions"><span className="practice-live-dot" />練習中</div></header><div className="practice-meta"><span className="section-pill">{activeSection?.name ?? "セクション未設定"}</span><span className="practice-song-title">{activeSection ? sectionKindLabel(activeSection.kind) : "歌詞・コード表示"}</span><span className="key-pill">キー {keyOffset > 0 ? `+${keyOffset}` : keyOffset}</span></div><div className="lyric-stage"><div className={`lyric-stage-line ${practiceMode === "code" ? "is-hidden" : ""}`}>{activeLyric?.text ?? "歌詞タイムラインを確認中"}</div>{practiceMode !== "lyrics" && <div className="lyric-stage-code">{activeCode?.name ?? "コード未登録"}</div>}<div className="lyric-stage-line next-line">{practiceMode === "both" ? "" : ""}</div></div><button className="settings-handle" onClick={() => setSettingsOpen((value) => !value)} aria-label="設定を開く"><span />上にスワイプして設定</button><div className="practice-settings-sheet" aria-hidden={!settingsOpen}><div className="sheet-grabber" onClick={() => setSettingsOpen(false)} /><div className="sheet-heading"><strong>練習設定</strong><button onClick={() => setSettingsOpen(false)}>閉じる</button></div><div className="setting-row"><span>画面向き</span><div className="segmented"><button className={orientation === "portrait" ? "active" : ""} onClick={() => setOrientation("portrait")}>縦</button><button className={orientation === "landscape" ? "active" : ""} onClick={() => setOrientation("landscape")}>横</button></div></div><div className="setting-row"><span>再生前カウントイン <small className="setting-help">現在のデモは4/4</small></span><div className="segmented"><button className={countInBeats === 0 ? "active" : ""} onClick={() => setCountInBeats(0)}>なし</button><button className={countInBeats === 4 ? "active" : ""} onClick={() => setCountInBeats(4)}>4拍</button><button className={countInBeats === 8 ? "active" : ""} onClick={() => setCountInBeats(8)}>8拍</button></div></div>{countInActive && <div className="count-in-display">カウントイン <b>{countInBeat} / {countInBeats}</b></div>}<div className="setting-row"><span>拍子 <small className="setting-help">デモ拍グリッドを切替</small></span><div className="segmented"><button className={project.rhythm.meter.numerator === 3 && project.rhythm.meter.denominator === 4 ? "active" : ""} onClick={() => setDemoMeter(3, 4)}>3/4</button><button className={project.rhythm.meter.numerator === 4 && project.rhythm.meter.denominator === 4 ? "active" : ""} onClick={() => setDemoMeter(4, 4)}>4/4</button><button className={project.rhythm.meter.numerator === 6 && project.rhythm.meter.denominator === 8 ? "active" : ""} onClick={() => setDemoMeter(6, 8)}>6/8</button></div></div><div className="live-follow-card"><div><strong>演奏追従モード</strong><small>{micStatus === "ready" ? "マイク入力を監視中（自動拍追従は未接続）" : "バンド演奏向け・現在は入力レベル確認まで"}</small></div><button onClick={() => { if (micStatus === "ready" || micStatus === "requesting") { stopMicrophone(); setLiveFollowEnabled(false); } else { setLiveFollowEnabled(true); void startMicrophone(); } }}>{micStatus === "ready" ? "停止" : micStatus === "requesting" ? "許可待ち" : "マイクを開始"}</button><div className="mic-meter"><span style={{ width: `${Math.round(micLevel * 100)}%` }} /></div>{micStatus === "error" && <em>マイクを利用できません。ブラウザの許可設定を確認してください。</em>}</div><label className="volume-setting">クリック音量 <b>{Math.round(clickVolume * 100)}%</b><input type="range" min="0" max="0.8" step="0.001" value={clickVolume} onChange={(event) => setClickVolume(Number(event.target.value))} /></label><div className="stem-volume-grid">{Object.entries(stemVolumes).map(([part, volume]) => <label key={part}><span>{stemPartLabel(part)}</span><input type="range" min="0" max="1" step="0.01" value={volume} onChange={(event) => setStemVolumes((current) => ({ ...current, [part]: Number(event.target.value) }))} /><b>{Math.round(volume * 100)}%</b></label>)}</div><div className="practice-toolbar"><div className="mode-tabs"><button className={practiceMode === "lyrics" ? "active" : ""} onClick={() => setPracticeMode("lyrics")}>歌詞</button><button className={practiceMode === "code" ? "active" : ""} onClick={() => setPracticeMode("code")}>コード</button><button className={practiceMode === "both" ? "active" : ""} onClick={() => setPracticeMode("both")}>歌詞＋コード</button></div><button className={`big-click ${clickEnabled ? "active" : ""}`} onClick={() => setClickEnabled((value) => !value)}>♩ クリック {clickEnabled ? "ON" : "OFF"}</button></div><div className="practice-secondary-actions"><button onClick={() => setLoopSectionId(loopSectionId ? "" : activeSection?.id ?? "")}>↻ {loopSection ? `${loopSection.name} ループ中` : "セクションループ"}</button><button onClick={() => setView("lyrics")}>資料・編集 ▼</button></div><div className="practice-controls"><div className="step-control"><button onClick={() => setTempoMultiplier((value) => Math.max(0.5, Number((value - 0.05).toFixed(2))))}>−</button><span>テンポ <b>{formatBpm(project.rhythm.globalBpm * tempoMultiplier)}</b> · {Math.round(tempoMultiplier * 100)}%</span><button onClick={() => setTempoMultiplier((value) => Math.min(1.5, Number((value + 0.05).toFixed(2))))}>＋</button></div><div className="step-control"><button onClick={() => setKeyOffset((value) => Math.max(-12, value - 1))}>−</button><span>キー <b>{keyOffset > 0 ? `+${keyOffset}` : keyOffset}</b></span><button onClick={() => setKeyOffset((value) => Math.min(12, value + 1))}>＋</button></div></div><div className="transport-large"><button onClick={() => seekPlayback(0)}>|◀</button><button onClick={() => seekPlayback(currentTime - 10)}>↶</button><button className="play-large" onClick={togglePlayback}>{audioRef.current ? (audioRef.current.paused ? "▶" : "Ⅱ") : (isPlayingDemo ? "Ⅱ" : "▶")}</button><button onClick={() => seekPlayback(currentTime + 10)}>↷</button><button onClick={() => seekPlayback(project.durationSec)}>▶|</button></div><div className="practice-time">{formatTime(currentTime)} <span>/ {formatTime(project.durationSec)}</span></div>{audioUrl && <audio ref={audioRef} src={audioUrl} controls onLoadedMetadata={(event) => { const duration = event.currentTarget.duration; if (Number.isFinite(duration) && duration > 0 && Math.abs(duration - project.durationSec) > 0.01) updateProject({ durationSec: duration, rhythm: createDemoAnalysis(duration, project.rhythm.globalBpm, project.rhythm.sampleRate, project.rhythm.meter.numerator, project.rhythm.meter.denominator) }); }} onTimeUpdate={(event) => { const time = event.currentTarget.currentTime; setCurrentTime(time); Object.values(stemAudioRef.current).forEach((audio) => { if (Math.abs(audio.currentTime - time) > 0.08) audio.currentTime = time; }); }} onEnded={() => { Object.values(stemAudioRef.current).forEach((audio) => audio.pause()); setCurrentTime(0); }} />}{!audioUrl && <input className="practice-range" type="range" min="0" max={project.durationSec} step="0.000001" value={currentTime} onChange={(event) => seekPlayback(Number(event.target.value))} />}<div className="practice-footer-note">{selectedAsset ? `音源: ${selectedAsset.name}` : "デモ再生中"} · クリック音量 {Math.round(clickVolume * 100)}%</div></div></section>}
        {view === "lyrics" && <section className="lyrics-layout"><section className="panel"><div className="panel-heading"><div><p className="kicker">USER LYRICS</p><h2>歌詞を貼り付け</h2></div><span className="badge neutral">正本データ</span></div><textarea className="lyrics-input" value={project.lyricsText} onChange={(event) => updateProject({ lyricsText: event.target.value })} rows={12} placeholder="行ごとに歌詞を入力。空行でセクションを分けます。" /><button className="primary" onClick={importLyrics}>セクション候補を作成</button><p className="hint">歌詞はユーザー提供データを正本にし、音源解析はタイミング候補の補助に使います。</p></section><section className="panel"><div className="panel-heading"><div><p className="kicker">TIMELINE</p><h2>歌詞タイムテーブル</h2></div><span className="badge neutral">{project.sections.length} sections</span></div><div className="naming-guide"><strong>命名ルール</strong><span>役割名を先に置き、回数は数字で表します。派生部分は <b>'</b> を付けます。色は左端の細いラインだけに使い、歌詞の文字色とは重ねません。</span><div className="template-chips">{sectionTemplates.map((template, index) => <span className="template-chip" title={template.description} style={{ borderColor: sectionColors[index] }} key={template.name}><i style={{ backgroundColor: sectionColors[index] }} />{template.name}</span>)}</div></div>{project.sections.length === 0 ? <p className="muted">まだセクション候補がありません。歌詞を貼り付けて「セクション候補を作成」を押してください。</p> : <div className="section-list">{project.sections.map((section, index) => <div className="section-card" style={{ borderLeftColor: sectionColors[index % sectionColors.length] }} key={section.id}><div><strong>{section.name}</strong><small>{formatTime(section.startSec)} – {formatTime(section.endSec)} · {sectionKindLabel(section.kind)}</small></div><span>{section.lyricLineIds.length}行</span></div>)}</div>}<div className="lyric-table">{project.lyricLines.map((line, index) => { const sectionIndex = sectionIndexForLyric(line.id); return <div className="lyric-row" style={{ borderLeftColor: sectionIndex >= 0 ? sectionColors[sectionIndex % sectionColors.length] : "#284256" }} key={line.id}><span>{String(index + 1).padStart(2, "0")}</span><strong>{line.text}</strong><input aria-label={`${index + 1}行目開始秒`} type="number" step="0.000001" min="0" placeholder="開始秒" value={line.startSec ?? ""} onChange={(event) => updateLyricTime(line.id, event.target.value, "startSec")} /><input aria-label={`${index + 1}行目終了秒`} type="number" step="0.000001" min="0" placeholder="終了秒" value={line.endSec ?? ""} onChange={(event) => updateLyricTime(line.id, event.target.value, "endSec")} /></div>; })}</div><div className="codes-panel"><div className="codes-heading"><div><p className="kicker">CHORDS / FUTURE CODES</p><h3>コードを仮登録</h3></div><span className="badge neutral">手入力・保存準備済み</span></div><p className="hint">自動コード推定は後で解析ジョブへ接続します。今は耳コピしたコード名と開始・終了秒を先に保存できます。</p><div className="code-form"><input aria-label="コード名" value={codeName} onChange={(event) => setCodeName(event.target.value)} placeholder="例: Am7 / C / Fmaj7" /><input aria-label="コード開始秒" type="number" min="0" step="0.000001" value={codeStartSec} onChange={(event) => setCodeStartSec(event.target.value)} placeholder="開始秒" /><input aria-label="コード終了秒" type="number" min="0" step="0.000001" value={codeEndSec} onChange={(event) => setCodeEndSec(event.target.value)} placeholder="終了秒" /><button className="secondary" onClick={addCodeEvent}>コードを追加</button></div>{project.futureCodes.length > 0 && <div className="code-list">{project.futureCodes.map((code) => <div className="code-row" key={code.id}><strong>{code.name}</strong><span>{code.startSec === null ? "開始未設定" : formatTime(code.startSec)} – {code.endSec === null ? "終了未設定" : formatTime(code.endSec)}</span></div>)}</div>}</div></section></section>}
      </main>
      <footer><span>PulseRoom / 高精度タイムライン基盤</span><span>コード手入力・タイムライン保存対応 / 自動推定は解析ジョブ接続待ち</span></footer>
    </div>
  );
}
