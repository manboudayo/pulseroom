import { useEffect, useMemo, useRef, useState } from "react";
import { AnalysisView } from "./components/AnalysisView";
import { DashboardView } from "./components/DashboardView";
import { LyricsView } from "./components/LyricsView";
import { PracticeView } from "./components/PracticeView";
import type {
  AssetKind,
  ManualRhythmOverrides,
  SelectableStemPart,
  SongProject,
  StemAsset,
  TrackAsset,
} from "./domain/music";
import { restoreProject, toPersistableProject } from "./domain/project-storage";
import {
  API_BASE_URL,
  alignLyricsOnServer,
  apiHeaders,
  deleteAssetOnServer,
  describeHttpError,
  fetchAssetSignedUrl,
  fetchSongById,
  retryJobOnServer,
} from "./lib/api";
import { makeInitialProject, parseLyrics, statusLabel } from "./lib/lyrics";
import { applyManualRhythmOverrides, formatBpm, normalizeServerRhythm } from "./lib/rhythm";
import { useViewportLayout } from "./lib/viewport";

type PendingUpload = { localId: string; file: File; kind: AssetKind; part?: SelectableStemPart };

const STORAGE_KEY = "pulseroom:demo-song:v2";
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

  const [apiStatus, setApiStatus] = useState<"offline" | "connected" | "auth-required">("offline");
  const [authToken, setAuthToken] = useState<string | null>(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [authEmail, setAuthEmail] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [youtubeBusy, setYoutubeBusy] = useState(false);
  const [youtubeError, setYoutubeError] = useState("");
  const [apiNotice, setApiNotice] = useState("");
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [alignBusy, setAlignBusy] = useState(false);
  const [alignMessage, setAlignMessage] = useState("");
  const [alignError, setAlignError] = useState("");

  const clientProjectIdRef = useRef(stableClientProjectId());
  const apiSongIdRef = useRef<string | null>(localStorage.getItem(API_SONG_ID_KEY));
  const apiCreateInFlightRef = useRef<Promise<string | null> | null>(null);
  const restoredSongIdRef = useRef<string | null>(null);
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
  const [assetPreviewUrls, setAssetPreviewUrls] = useState<Record<string, string>>({});
  const [selectedStemParts, setSelectedStemParts] = useState<SelectableStemPart[]>(
    () => (project.confirmedStemParts?.filter((part) => part !== "mix") as SelectableStemPart[] | undefined) ?? [
      "vocal",
      "drums",
      "bass",
      "guitar",
      "piano",
      "synth",
      "strings",
    ],
  );
  const [instrumentConfirmed, setInstrumentConfirmed] = useState(project.instrumentConfirmationStatus === "confirmed");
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

  // Restore server song assets, stems, rhythm, audioMeta & reissue signed URLs after reload
  const restoreFromServer = async (songId: string, token: string | null, signal?: AbortSignal) => {
    const serverSong = await fetchSongById(songId, token, signal);
    if (!serverSong || signal?.aborted) return;

    const serverAssets = Array.isArray(serverSong.assets) ? serverSong.assets : [];
    const serverStems = Array.isArray(serverSong.stems) ? serverSong.stems : [];
    const mainAudio = serverAssets.find((asset) => asset.kind === "audio");

    let mainSignedUrl: string | null = null;
    if (mainAudio) {
      mainSignedUrl = await fetchAssetSignedUrl(songId, mainAudio.id, token, signal);
      if (mainSignedUrl && !signal?.aborted) setAudioUrl(mainSignedUrl);
    }

    const nextStemUrls: Record<string, string> = {};
    for (const stem of serverStems) {
      if (signal?.aborted) return;
      const url = await fetchAssetSignedUrl(songId, stem.id, token, signal);
      if (url) nextStemUrls[stem.part] = url;
    }
    if (Object.keys(nextStemUrls).length > 0 && !signal?.aborted) {
      setStemUrls((prev) => ({ ...prev, ...nextStemUrls }));
    }

    const nextPreviews: Record<string, string> = {};
    for (const asset of serverAssets) {
      if (asset.kind !== "image" || signal?.aborted) continue;
      const url = await fetchAssetSignedUrl(songId, asset.id, token, signal);
      if (url) nextPreviews[asset.id] = url;
    }
    if (Object.keys(nextPreviews).length > 0 && !signal?.aborted) {
      setAssetPreviewUrls((prev) => ({ ...prev, ...nextPreviews }));
    }

    if (signal?.aborted) return;
    setProject((current) => {
      const nextDuration = typeof serverSong.durationSec === "number" && serverSong.durationSec > 0
        ? serverSong.durationSec
        : current.durationSec;
      const normalizedRhythm = serverSong.rhythm
        ? normalizeServerRhythm(serverSong.rhythm, current.rhythm, nextDuration)
        : current.rhythm;
      const mergedAssets: TrackAsset[] = serverAssets.length > 0
        ? serverAssets.map((a) => ({
            ...a,
            localUrl: a.id === mainAudio?.id ? (mainSignedUrl ?? undefined) : nextPreviews[a.id],
          }))
        : current.assets;
      const mergedStems: StemAsset[] = serverStems.length > 0
        ? serverStems.map((s) => ({ ...s, localUrl: nextStemUrls[s.part] }))
        : current.stems;
      return {
        ...current,
        durationSec: nextDuration,
        sourceAssetId: mainAudio?.id ?? current.sourceAssetId,
        assets: mergedAssets,
        stems: mergedStems,
        rhythm: normalizedRhythm,
        audioMeta: serverSong.audioMeta ?? current.audioMeta ?? null,
        manualRhythmOverrides: serverSong.manualRhythmOverrides ?? current.manualRhythmOverrides ?? null,
        analysisJobId: serverSong.analysisJobId ?? current.analysisJobId,
        updatedAt: new Date().toISOString(),
      };
    });
  };

  // Sync project metadata to API (debounced) & restore once per song session
  const syncSignature = useMemo(
    () => JSON.stringify({
      title: project.title,
      artist: project.artist,
      youtubeUrl: project.youtubeUrl,
      durationSec: project.durationSec,
      lyricsText: project.lyricsText,
      sections: project.sections,
      lyricLines: project.lyricLines,
      futureCodes: project.futureCodes,
      manualRhythmOverrides: project.manualRhythmOverrides ?? null,
      confirmedStemParts: project.confirmedStemParts ?? [],
      instrumentConfirmationStatus: project.instrumentConfirmationStatus ?? "pending",
    }),
    [
      project.title,
      project.artist,
      project.youtubeUrl,
      project.durationSec,
      project.lyricsText,
      project.sections,
      project.lyricLines,
      project.futureCodes,
      project.manualRhythmOverrides,
      project.confirmedStemParts,
      project.instrumentConfirmationStatus,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const syncToApi = async () => {
        try {
          const healthResponse = await fetch(`${API_BASE_URL}/api/health`, { signal: controller.signal });
          if (!healthResponse.ok) throw new Error("API unavailable");
          const health = (await healthResponse.json()) as { auth?: string };
          if (health.auth === "allowlist" && !authToken) {
            if (!cancelled) setApiStatus("auth-required");
            return;
          }

          const payload = {
            clientProjectId: clientProjectIdRef.current,
            ...JSON.parse(syncSignature),
          };

          if (!apiSongIdRef.current) {
            const listResponse = await fetch(`${API_BASE_URL}/api/songs`, {
              headers: apiHeaders(authToken),
              signal: controller.signal,
            });
            if (listResponse.status === 401) {
              if (!cancelled) setApiStatus("auth-required");
              return;
            }
            if (listResponse.ok) {
              const listed = (await listResponse.json()) as { songs?: Array<{ id?: string; clientProjectId?: string | null }> };
              const existing = listed.songs?.find((song) => song.clientProjectId === clientProjectIdRef.current);
              if (existing?.id) apiSongIdRef.current = existing.id;
            }
          }

          if (!apiSongIdRef.current) {
            if (!apiCreateInFlightRef.current) {
              apiCreateInFlightRef.current = fetch(`${API_BASE_URL}/api/songs`, {
                method: "POST",
                headers: apiHeaders(authToken, true),
                body: JSON.stringify(payload),
              })
                .then(async (createdResponse) => {
                  if (!createdResponse.ok) throw new Error("API create failed");
                  const created = (await createdResponse.json()) as { song?: { id?: string } };
                  return created.song?.id ?? null;
                })
                .finally(() => {
                  apiCreateInFlightRef.current = null;
                });
            }
            const createdId = await apiCreateInFlightRef.current;
            if (createdId && !cancelled) {
              apiSongIdRef.current = createdId;
              localStorage.setItem(API_SONG_ID_KEY, createdId);
              setApiSongReady(true);
            }
          } else {
            localStorage.setItem(API_SONG_ID_KEY, apiSongIdRef.current);
            // First time connecting to an existing song after page reload: restore assets/signed URLs before patching
            if (restoredSongIdRef.current !== apiSongIdRef.current) {
              restoredSongIdRef.current = apiSongIdRef.current;
              await restoreFromServer(apiSongIdRef.current, authToken, controller.signal);
            }
            const patchResponse = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}`, {
              method: "PATCH",
              headers: apiHeaders(authToken, true),
              body: JSON.stringify(payload),
              signal: controller.signal,
            });
            if (patchResponse.status === 401) {
              if (!cancelled) setApiStatus("auth-required");
              return;
            }
            if (patchResponse.status === 404) {
              // Saved ID no longer exists on server; clear and recreate on next sync
              localStorage.removeItem(API_SONG_ID_KEY);
              apiSongIdRef.current = null;
              restoredSongIdRef.current = null;
              throw new Error("Song not found on server");
            }
            if (!patchResponse.ok) throw new Error("API sync failed");
          }

          if (!cancelled) {
            setApiSongReady(Boolean(apiSongIdRef.current));
            setApiStatus("connected");
          }
        } catch {
          if (controller.signal.aborted) return;
          if (!cancelled) setApiStatus((current) => (current === "auth-required" ? current : "offline"));
        }
      };
      void syncToApi();
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [syncSignature, authToken]);

  // Poll analysis job status & normalize rhythm payload when completed
  useEffect(() => {
    if (!apiSongIdRef.current || !project.analysisJobId || apiStatus === "auth-required") return;
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/api/jobs/${project.analysisJobId}`, {
          headers: apiHeaders(authToken),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("analysis job unavailable");
        const body = (await response.json()) as { job?: { status?: string; progress?: number; error?: string | null; stage?: string } };
        const status = body.job?.status;
        const rhythmStatus =
          status === "queued"
            ? "queued"
            : status === "running"
              ? "analyzing"
              : status === "succeeded"
                ? "needs_review"
                : status === "failed" || status === "superseded"
                  ? "failed"
                  : null;
        setProject((current) => ({
          ...current,
          rhythm: rhythmStatus
            ? {
                ...current.rhythm,
                status: rhythmStatus,
                note:
                  status === "failed"
                    ? `解析に失敗しました: ${body.job?.error ?? "unknown_error"}`
                    : `API解析ジョブ ${body.job?.progress ?? 0}% (${body.job?.stage ?? status ?? ""})`,
              }
            : current.rhythm,
          updatedAt: new Date().toISOString(),
        }));
        if (status === "succeeded" && apiSongIdRef.current) {
          const song = await fetchSongById(apiSongIdRef.current, authToken, controller.signal);
          if (song) {
            setProject((current) => {
              const nextDuration = typeof song.durationSec === "number" && song.durationSec > 0 ? song.durationSec : current.durationSec;
              return {
                ...current,
                durationSec: nextDuration,
                audioMeta: song.audioMeta ?? current.audioMeta ?? null,
                rhythm: song.rhythm ? normalizeServerRhythm(song.rhythm, current.rhythm, nextDuration) : current.rhythm,
                updatedAt: new Date().toISOString(),
              };
            });
          }
          return;
        }
        if (status === "failed" || status === "superseded") return;
        timer = window.setTimeout(() => void poll(), 1000);
      } catch {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [authToken, project.analysisJobId, apiStatus]);

  // Upload queued files to server and bind signed playback URLs
  useEffect(() => {
    if (!apiSongReady || !apiSongIdRef.current || uploadInFlightRef.current || pendingUploadsRef.current.length === 0) return;
    const controller = new AbortController();
    const queued = pendingUploadsRef.current.splice(0);
    uploadInFlightRef.current = true;
    const upload = async () => {
      const failed: PendingUpload[] = [];
      for (const item of queued) {
        try {
          const headers = {
            ...apiHeaders(authToken),
            "content-type": item.file.type || "application/octet-stream",
            "x-asset-kind": item.kind,
            "x-file-name": encodeURIComponent(item.file.name),
            ...(item.part ? { "x-stem-part": item.part } : {}),
          };
          const response = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/assets`, {
            method: "POST",
            headers,
            body: item.file,
            signal: controller.signal,
          });
          if (!response.ok) {
            const errBody = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
            setApiNotice(describeHttpError(response.status, errBody));
            throw new Error("asset upload failed");
          }
          const body = (await response.json()) as { asset?: TrackAsset & { part?: SelectableStemPart } };
          const uploadedAsset = body.asset;
          if (!uploadedAsset?.id) throw new Error("asset response invalid");
          const playbackUrl = await fetchAssetSignedUrl(apiSongIdRef.current!, uploadedAsset.id, authToken, controller.signal);
          const part = item.part;
          if (part && playbackUrl) setStemUrls((current) => ({ ...current, [part]: playbackUrl }));
          if (!part && item.kind === "audio" && playbackUrl) setAudioUrl(playbackUrl);
          if (!part && item.kind === "image" && playbackUrl) {
            setAssetPreviewUrls((current) => ({ ...current, [uploadedAsset.id]: playbackUrl }));
          }
          setProject((current) => {
            if (part) {
              const local = current.stems.find((asset) => asset.id === item.localId);
              return {
                ...current,
                stems: current.stems.map((asset) =>
                  asset.id === item.localId
                    ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl, part, kind: "audio" as const }
                    : asset,
                ),
                updatedAt: new Date().toISOString(),
              };
            }
            const local = current.assets.find((asset) => asset.id === item.localId);
            return {
              ...current,
              assets: current.assets.map((asset) =>
                asset.id === item.localId ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl } : asset,
              ),
              sourceAssetId: current.sourceAssetId === item.localId ? uploadedAsset.id : current.sourceAssetId,
              updatedAt: new Date().toISOString(),
            };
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
    return () => {
      controller.abort();
      uploadInFlightRef.current = false;
    };
  }, [apiSongReady, authToken, pendingUploadVersion]);

  const login = async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: apiHeaders(null, true),
        body: JSON.stringify({ email: authEmail, code: authCode }),
      });
      const body = (await response.json()) as { token?: string; error?: string };
      if (!response.ok || !body.token) {
        throw new Error(
          body.error === "invalid_login"
            ? "メールアドレスまたはログインコードが違います。"
            : describeHttpError(response.status, body),
        );
      }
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
    setApiSongReady(false);
    restoredSongIdRef.current = null;
  };

  const selectedAsset = project.assets.find((asset) => asset.id === project.sourceAssetId);
  const currentBeat = useMemo(
    () => effectiveRhythm.beatGrid.reduce((last, beat, index) => (beat.timeSec <= currentTime ? index : last), -1),
    [currentTime, effectiveRhythm.beatGrid],
  );
  const loopSection = project.sections.find((section) => section.id === loopSectionId);
  const activeSection = project.sections.find((section) => currentTime >= section.startSec && currentTime < section.endSec);

  const activeLyricIndex = project.lyricLines.findIndex(
    (line) => line.startSec !== null && currentTime >= line.startSec && (line.endSec === null || currentTime < line.endSec),
  );
  const activeLyric = activeLyricIndex >= 0 ? project.lyricLines[activeLyricIndex] : undefined;
  const nextLyric = useMemo(() => {
    if (activeLyricIndex >= 0) return project.lyricLines[activeLyricIndex + 1];
    return project.lyricLines.find((line) => line.startSec !== null && line.startSec > currentTime);
  }, [activeLyricIndex, project.lyricLines, currentTime]);

  const sortedCodes = useMemo(
    () => [...project.futureCodes].sort((a, b) => (a.startSec ?? Number.POSITIVE_INFINITY) - (b.startSec ?? Number.POSITIVE_INFINITY)),
    [project.futureCodes],
  );
  const activeCodeIndex = sortedCodes.findIndex(
    (code) => code.startSec !== null && currentTime >= code.startSec && (code.endSec === null || currentTime < code.endSec),
  );
  const activeCode = activeCodeIndex >= 0 ? sortedCodes[activeCodeIndex] : undefined;
  const nextCode = useMemo(() => {
    if (activeCodeIndex >= 0) return sortedCodes[activeCodeIndex + 1];
    return sortedCodes.find((code) => code.startSec !== null && code.startSec > currentTime);
  }, [activeCodeIndex, sortedCodes, currentTime]);

  // Microphone monitor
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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const AudioContextClass =
        window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
        for (const value of data) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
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

  // Stem audio elements sync (URL, volume, mute, playbackRate)
  useEffect(() => {
    Object.entries(stemUrls).forEach(([part, url]) => {
      const existing = stemAudioRef.current[part];
      if (!existing || existing.src !== url) {
        existing?.pause();
        const element = new Audio(url);
        element.preload = "auto";
        element.volume = stemMuted[part] ? 0 : (stemVolumes[part] ?? 1);
        element.playbackRate = tempoMultiplier;
        stemAudioRef.current[part] = element;
      }
    });
    Object.keys(stemAudioRef.current).forEach((part) => {
      if (!stemUrls[part]) {
        stemAudioRef.current[part]?.pause();
        delete stemAudioRef.current[part];
      }
    });
  }, [stemUrls]);

  useEffect(() => {
    Object.entries(stemAudioRef.current).forEach(([part, element]) => {
      element.volume = stemMuted[part] ? 0 : (stemVolumes[part] ?? 1);
    });
  }, [stemVolumes, stemMuted]);

  // Sync playbackRate to real main audio & all stem audio elements
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = tempoMultiplier;
    Object.values(stemAudioRef.current).forEach((element) => {
      element.playbackRate = tempoMultiplier;
    });
  }, [tempoMultiplier, audioUrl]);

  useEffect(() => () => Object.values(stemAudioRef.current).forEach((element) => element.pause()), []);

  const playClickTone = (accent: boolean) => {
    if (!clickEnabled || clickVolume <= 0) return;
    const AudioContextClass =
      window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = audioContextRef.current ?? new AudioContextClass();
    audioContextRef.current = context;
    if (context.state === "suspended") void context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = accent ? 1320 : 880;
    const now = context.currentTime;
    const level = Math.min(0.8, Math.max(0.01, clickVolume));
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(accent ? level : level * 0.65, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.06);
  };

  useEffect(() => {
    if (currentBeat >= 0 && currentBeat !== lastBeatRef.current && (isPlayingDemo || !audioRef.current?.paused)) {
      lastBeatRef.current = currentBeat;
      const marker = effectiveRhythm.beatGrid[currentBeat];
      if (marker) playClickTone(marker.beatInBar === 0);
    }
  }, [currentBeat, isPlayingDemo, clickEnabled, clickVolume, effectiveRhythm.beatGrid]);

  useEffect(() => {
    if (!isPlayingDemo || audioUrl) return;
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const delta = ((now - previous) / 1000) * tempoMultiplier;
      previous = now;
      setCurrentTime((prev) => {
        const next = prev + delta;
        if (loopSection && next >= loopSection.endSec) return loopSection.startSec;
        return next >= project.durationSec ? 0 : next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isPlayingDemo, audioUrl, tempoMultiplier, project.durationSec, loopSection]);

  const startPlaybackNow = () => {
    if (audioUrl && audioRef.current) {
      audioRef.current.playbackRate = tempoMultiplier;
      void audioRef.current.play();
      Object.values(stemAudioRef.current).forEach((element) => {
        element.currentTime = audioRef.current?.currentTime ?? currentTime;
        element.playbackRate = tempoMultiplier;
        void element.play();
      });
      setIsPlayingDemo(true);
      return;
    }
    setIsPlayingDemo(true);
  };

  const togglePlayback = () => {
    if (countInActive) {
      setCountInActive(false);
      setCountInBeat(0);
      return;
    }
    if (audioUrl && audioRef.current) {
      if (!audioRef.current.paused) {
        audioRef.current.pause();
        Object.values(stemAudioRef.current).forEach((element) => element.pause());
        setIsPlayingDemo(false);
        return;
      }
      if (countInBeats > 0) {
        setCountInActive(true);
        setCountInBeat(1);
        return;
      }
      startPlaybackNow();
      return;
    }
    if (isPlayingDemo) {
      setIsPlayingDemo(false);
      return;
    }
    if (countInBeats > 0) {
      setCountInActive(true);
      setCountInBeat(1);
      return;
    }
    startPlaybackNow();
  };

  useEffect(() => {
    if (!countInActive || countInBeats === 0) return;
    const beatMs = (60 / Math.max(20, effectiveRhythm.globalBpm * tempoMultiplier)) * 1000;
    playClickTone((countInBeat - 1) % effectiveRhythm.meter.numerator === 0);
    const timer = window.setTimeout(() => {
      if (countInBeat >= countInBeats) {
        setCountInActive(false);
        setCountInBeat(0);
        startPlaybackNow();
      } else {
        setCountInBeat((prev) => prev + 1);
      }
    }, beatMs);
    return () => window.clearTimeout(timer);
  }, [countInActive, countInBeat, countInBeats, effectiveRhythm.globalBpm, effectiveRhythm.meter.numerator, tempoMultiplier]);

  const seekTo = (nextTime: number) => {
    const clamped = Math.max(0, Math.min(project.durationSec, nextTime));
    setCurrentTime(clamped);
    lastBeatRef.current = -1;
    if (audioRef.current) audioRef.current.currentTime = clamped;
    Object.values(stemAudioRef.current).forEach((element) => {
      element.currentTime = clamped;
    });
  };

  // Keyboard shortcuts for PC / external keyboard on iPad in practice view
  useEffect(() => {
    if (view !== "practice") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (event.code === "Space") {
        event.preventDefault();
        togglePlayback();
      } else if (event.code === "ArrowLeft") {
        event.preventDefault();
        seekTo(currentTime - 5);
      } else if (event.code === "ArrowRight") {
        event.preventDefault();
        seekTo(currentTime + 5);
      } else if (event.key.toLowerCase() === "l") {
        event.preventDefault();
        viewport.setOrientationMode(viewport.effectiveOrientation === "landscape" ? "portrait" : "landscape");
      } else if (event.key.toLowerCase() === "c") {
        event.preventDefault();
        setClickEnabled((v) => !v);
      } else if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        setSettingsOpen((v) => !v);
      } else if (event.code === "Escape") {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, currentTime, viewport.effectiveOrientation, isPlayingDemo, countInActive, countInBeats]);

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
    pendingUploadsRef.current.push({ localId: asset.id, file, kind: "audio" });
    setPendingUploadVersion((value) => value + 1);
    updateProject({
      title: file.name.replace(/\.[^.]+$/, ""),
      sourceAssetId: asset.id,
      assets: [asset, ...project.assets.filter((item) => item.kind !== "audio")],
      rhythm: { ...project.rhythm, status: "idle", note: "音源を読み込みました。「解析を開始」でサーバー解析を実行できます。" },
    });
  };

  const importAttachment = (file: File) => {
    const localUrl = URL.createObjectURL(file);
    const kind: AssetKind = file.type.startsWith("image/")
      ? "image"
      : file.name.endsWith(".json")
        ? "analysis"
        : file.name.endsWith(".txt") || file.name.endsWith(".md")
          ? "lyrics"
          : "other";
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
    pendingUploadsRef.current.push({ localId: asset.id, file, kind });
    setPendingUploadVersion((value) => value + 1);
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
    pendingUploadsRef.current.push({ localId: stem.id, file, kind: "audio", part });
    setPendingUploadVersion((value) => value + 1);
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
      const response = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/youtube`, {
        method: "POST",
        headers: apiHeaders(authToken, true),
        body: JSON.stringify({ url: rawUrl }),
      });
      const body = (await response.json()) as {
        error?: string;
        message?: string;
        asset?: TrackAsset;
        song?: { title?: string; artist?: string; youtubeUrl?: string; durationSec?: number };
      };
      if (!response.ok || !body.asset?.id) {
        throw new Error(describeHttpError(response.status, body));
      }
      const playbackUrl = await fetchAssetSignedUrl(apiSongIdRef.current, body.asset.id, authToken);
      if (playbackUrl) setAudioUrl(playbackUrl);
      const uploadedAsset: TrackAsset = { ...body.asset, localUrl: playbackUrl ?? undefined };
      let jobId: string | null = project.analysisJobId;
      const analysisRes = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/analysis`, {
        method: "POST",
        headers: apiHeaders(authToken, true),
        body: "{}",
      }).catch(() => null);
      if (analysisRes?.ok) {
        const analysisBody = (await analysisRes.json().catch(() => ({}))) as { job?: { id?: string } };
        if (analysisBody.job?.id) jobId = analysisBody.job.id;
      }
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
        const response = await fetch(`${API_BASE_URL}/api/songs/${apiSongIdRef.current}/analysis`, {
          method: "POST",
          headers: apiHeaders(authToken, true),
          body: "{}",
        });
        const body = (await response.json()) as { job?: { id?: string }; error?: string; message?: string };
        if (response.ok && body.job?.id) {
          updateProject({
            analysisJobId: body.job.id,
            rhythm: { ...project.rhythm, status: "queued", note: "API解析ジョブを待機キューへ登録しました。" },
          });
          return;
        }
        updateProject({
          rhythm: { ...project.rhythm, status: "failed", note: describeHttpError(response.status, body) },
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

  const isPlaying = isPlayingDemo || Boolean(audioUrl && audioRef.current && !audioRef.current.paused);

  return (
    <div className={`app-shell device-${viewport.deviceProfile} ${view === "practice" ? "practice-shell" : ""}`}>
      {apiStatus === "auth-required" && (
        <div className="auth-gate">
          <div className="auth-card">
            <p className="kicker">PRIVATE WORKSPACE</p>
            <h2>PulseRoom にログイン</h2>
            <p className="muted">
              許可されたメンバーだけが曲データと音源を保存・解析できます。ログインコードは英数字を含む文字列に対応しています。
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void login();
              }}
            >
              <label className="field-label">
                メールアドレス
                <input
                  type="email"
                  autoComplete="email"
                  value={authEmail}
                  onChange={(event) => setAuthEmail(event.target.value)}
                  placeholder="member@example.com"
                />
              </label>
              <label className="field-label">
                ログインコード（英数字対応）
                <input
                  type="text"
                  inputMode="text"
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={authCode}
                  onChange={(event) => setAuthCode(event.target.value)}
                  placeholder="英数字のログインコードを入力"
                />
              </label>
              {authError && <p className="error-text">{authError}</p>}
              <button className="primary" type="submit" disabled={authBusy || !authEmail.trim() || !authCode.trim()}>
                {authBusy ? "確認中…" : "ログイン"}
              </button>
            </form>
          </div>
        </div>
      )}

      {view !== "practice" && (
        <header className="topbar">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true" />
            <div>
              <strong>PulseRoom</strong>
              <small>高精度クリック · 歌詞同期 · {viewport.deviceLabel}</small>
            </div>
          </div>
          <nav className="nav" aria-label="画面切替">
            <button className={view === "dashboard" ? "active" : ""} onClick={() => setView("dashboard")}>曲ワークスペース</button>
            <button className={view === "analysis" ? "active" : ""} onClick={() => setView("analysis")}>解析と10秒検証</button>
            <button onClick={() => setView("practice")}>練習プレイヤー</button>
            <button className={view === "lyrics" ? "active" : ""} onClick={() => setView("lyrics")}>歌詞・セクション</button>
          </nav>
          <div className="song-pill">
            <span>{formatBpm(effectiveRhythm.globalBpm)} BPM</span>
            <span className={`pill-status ${effectiveRhythm.status}`}>{statusLabel(effectiveRhythm.status)}</span>
            <span className={`pill-api ${apiStatus}`}>
              {apiStatus === "connected" ? "API保存中" : apiStatus === "auth-required" ? "要ログイン" : "ローカル保存"}
            </span>
            {authToken && (
              <button className="pill-logout" onClick={logout}>
                ログアウト
              </button>
            )}
          </div>
        </header>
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
            countInActive={countInActive}
            countInBeat={countInBeat}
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
            onToggleMic={() => {
              if (micStatus === "ready") stopMicrophone();
              else void startMicrophone();
            }}
            onSeek={seekTo}
            onTogglePlayback={togglePlayback}
            onAudioLoadedMetadata={(duration) => updateProject({ durationSec: duration })}
            onAudioTimeUpdate={(time) => {
              setCurrentTime(time);
              if (loopSection && time >= loopSection.endSec && audioRef.current) {
                audioRef.current.currentTime = loopSection.startSec;
                Object.values(stemAudioRef.current).forEach((el) => {
                  el.currentTime = loopSection.startSec;
                });
              }
            }}
            onAudioEnded={() => {
              setIsPlayingDemo(false);
              Object.values(stemAudioRef.current).forEach((el) => el.pause());
            }}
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
