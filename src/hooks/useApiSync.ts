// [役割] サーバーとの同期（曲の作成・更新の送信、再読み込み時の復元）
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ApiStatus } from "../domain/app-state";
import type { SongProject } from "../domain/music";
import {
  createSongOnServer,
  fetchApiHealth,
  fetchAssetSignedUrl,
  fetchJobOnServer,
  fetchSongById,
  listSongsOnServer,
  patchSongOnServer,
} from "../lib/api";
import { applyAnalyzedSong, applyJobStatus, mergeRestoredSong, replaceAutoStemUrls, usableAutoStems } from "../lib/song-sync";

const CLIENT_PROJECT_ID_KEY = "pulseroom:client-project-id";
const API_SONG_ID_KEY = "pulseroom:api-song-id";
const SYNC_DEBOUNCE_MS = 220;

function stableClientProjectId(): string {
  const stored = localStorage.getItem(CLIENT_PROJECT_ID_KEY);
  if (stored) return stored;
  const created = globalThis.crypto?.randomUUID?.() ?? `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem(CLIENT_PROJECT_ID_KEY, created);
  return created;
}

type Setters = {
  setProject: Dispatch<SetStateAction<SongProject>>;
  setAudioUrl: (url: string) => void;
  setStemUrls: Dispatch<SetStateAction<Record<string, string>>>;
  setAssetPreviewUrls: Dispatch<SetStateAction<Record<string, string>>>;
};

/**
 * Keeps the local project in step with the API:
 * - debounced create/patch of song metadata (creating at most one song per client project)
 * - one-time restore of server assets, stems, rhythm and signed URLs after a reload
 * - polling of the analysis job until it finishes
 */
export function useApiSync(project: SongProject, authToken: string | null, setters: Setters) {
  const { setProject, setAudioUrl, setStemUrls, setAssetPreviewUrls } = setters;
  // Which parts currently play a separated stem, so a newer separation (or none) can replace them.
  const autoStemPartsRef = useRef<string[]>([]);
  const applyAutoStemUrls = (autoUrls: Record<string, string>, uploadedParts: string[], uploadedUrls: Record<string, string> = {}) => {
    const oldAuto = autoStemPartsRef.current;
    autoStemPartsRef.current = Object.keys(autoUrls);
    setStemUrls((prev) => replaceAutoStemUrls({ ...prev, ...uploadedUrls }, autoUrls, oldAuto, uploadedParts));
  };
  const [apiStatus, setApiStatus] = useState<ApiStatus>("offline");
  const [apiSongReady, setApiSongReady] = useState(false);
  const clientProjectIdRef = useRef(stableClientProjectId());
  const apiSongIdRef = useRef<string | null>(localStorage.getItem(API_SONG_ID_KEY));
  const apiCreateInFlightRef = useRef<Promise<string | null> | null>(null);
  const restoredSongIdRef = useRef<string | null>(null);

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

    const stemUrls: Record<string, string> = {};
    for (const stem of serverStems) {
      if (signal?.aborted) return;
      const url = await fetchAssetSignedUrl(songId, stem.id, token, signal);
      if (url) stemUrls[stem.part] = url;
    }
    const autoUrls: Record<string, string> = {};
    for (const stem of usableAutoStems(serverSong, mainAudio?.id)) {
      if (signal?.aborted) return;
      const url = await fetchAssetSignedUrl(songId, stem.id, token, signal);
      if (url) autoUrls[stem.part] = url;
    }
    if (!signal?.aborted) applyAutoStemUrls(autoUrls, Object.keys(stemUrls), stemUrls);

    const previewUrls: Record<string, string> = {};
    for (const asset of serverAssets) {
      if (asset.kind !== "image" || signal?.aborted) continue;
      const url = await fetchAssetSignedUrl(songId, asset.id, token, signal);
      if (url) previewUrls[asset.id] = url;
    }
    if (Object.keys(previewUrls).length > 0 && !signal?.aborted) setAssetPreviewUrls((prev) => ({ ...prev, ...previewUrls }));

    if (signal?.aborted) return;
    setProject((current) => mergeRestoredSong(current, serverSong, { mainAudioId: mainAudio?.id, mainSignedUrl, stemUrls, previewUrls }));
  };

  // Only the user-editable fields are synced; assets/stems/rhythm are server-owned.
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
      manualTimeline: project.manualTimeline ?? null,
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
      project.manualTimeline,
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
          const health = await fetchApiHealth(controller.signal);
          if (health.auth === "allowlist" && !authToken) {
            if (!cancelled) setApiStatus("auth-required");
            return;
          }

          const payload = { clientProjectId: clientProjectIdRef.current, ...JSON.parse(syncSignature) };

          if (!apiSongIdRef.current) {
            const listed = await listSongsOnServer(authToken, controller.signal);
            if (listed.status === 401) {
              if (!cancelled) setApiStatus("auth-required");
              return;
            }
            const existing = listed.songs?.find((song) => song.clientProjectId === clientProjectIdRef.current);
            if (existing?.id) apiSongIdRef.current = existing.id;
          }

          if (!apiSongIdRef.current) {
            if (!apiCreateInFlightRef.current) {
              apiCreateInFlightRef.current = createSongOnServer(payload, authToken).finally(() => {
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
            const patchStatus = await patchSongOnServer(apiSongIdRef.current, payload, authToken, controller.signal);
            if (patchStatus === 401) {
              if (!cancelled) setApiStatus("auth-required");
              return;
            }
            if (patchStatus === 404) {
              // Saved ID no longer exists on server; clear and recreate on next sync
              localStorage.removeItem(API_SONG_ID_KEY);
              apiSongIdRef.current = null;
              restoredSongIdRef.current = null;
              throw new Error("Song not found on server");
            }
            if (patchStatus < 200 || patchStatus >= 300) throw new Error("API sync failed");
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
    }, SYNC_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [syncSignature, authToken]);

  // Poll analysis job status & normalize rhythm payload when completed
  useEffect(() => {
    if (!apiSongIdRef.current || !project.analysisJobId || apiStatus === "auth-required") return;
    const jobId = project.analysisJobId;
    const controller = new AbortController();
    let timer: number | undefined;
    const poll = async () => {
      try {
        const job = await fetchJobOnServer(jobId, authToken, controller.signal);
        const status = job?.status;
        setProject((current) => applyJobStatus(current, job));
        if (status === "succeeded" && apiSongIdRef.current) {
          const song = await fetchSongById(apiSongIdRef.current, authToken, controller.signal);
          if (song) {
            setProject((current) => applyAnalyzedSong(current, song));
            // Freshly separated stems: sign their URLs so the mixer can play them right away.
            const mainId = (song.assets ?? []).find((asset) => asset.kind === "audio")?.id;
            const urls: Record<string, string> = {};
            for (const stem of usableAutoStems(song, mainId)) {
              const url = await fetchAssetSignedUrl(apiSongIdRef.current, stem.id, authToken, controller.signal);
              if (url) urls[stem.part] = url;
            }
            if (!controller.signal.aborted) applyAutoStemUrls(urls, (song.stems ?? []).map((stem) => stem.part));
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

  /** Forget the server session state (used on logout). */
  const resetSession = () => {
    setApiStatus("auth-required");
    setApiSongReady(false);
    restoredSongIdRef.current = null;
  };

  return { apiStatus, setApiStatus, apiSongReady, apiSongIdRef, resetSession };
}
