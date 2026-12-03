import { useEffect, useRef, useState } from "react";
import {
  AUTH_TOKEN_KEY,
  createSong,
  fetchHealth,
  loginWithCode,
  requestAnalysisJob,
  toSongPayload,
  updateSong,
  type ApiStatus,
} from "../api/client";
import type { SongProject } from "../domain/music";
import { loadStoredProject, persistProject } from "../lib/demoProject";
import { createDemoAnalysis } from "../lib/rhythm";

/**
 * Owns the song project state, its localStorage persistence and the API sync
 * (health check, song create/patch, auth token, analysis job creation).
 * Behaviour matches the previous inline implementation in App.tsx.
 */
export function usePulseRoomSync() {
  const [project, setProject] = useState<SongProject>(loadStoredProject);
  const [apiStatus, setApiStatus] = useState<ApiStatus>("offline");
  const [authToken, setAuthToken] = useState<string | null>(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [authEmail, setAuthEmail] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const apiSongIdRef = useRef<string | null>(null);

  const updateProject = (patch: Partial<SongProject>) => setProject((prev) => ({ ...prev, ...patch, updatedAt: new Date().toISOString() }));

  useEffect(() => {
    try {
      persistProject(project);
    } catch {
      // Storageが使えない環境でも、画面内の練習機能は継続する。
    }
  }, [project]);

  useEffect(() => {
    let cancelled = false;
    const syncToApi = async () => {
      try {
        const health = await fetchHealth();
        if (health.auth === "allowlist" && !authToken) {
          if (!cancelled) setApiStatus("auth-required");
          return;
        }
        const payload = toSongPayload(project);
        if (!apiSongIdRef.current) {
          apiSongIdRef.current = await createSong(payload, authToken);
        } else {
          await updateSong(apiSongIdRef.current, payload, authToken);
        }
        if (!cancelled) setApiStatus("connected");
      } catch {
        if (!cancelled) setApiStatus((current) => current === "auth-required" ? current : "offline");
      }
    };
    void syncToApi();
    return () => { cancelled = true; };
  }, [project, authToken]);

  const login = async () => {
    setAuthBusy(true);
    setAuthError("");
    try {
      const token = await loginWithCode(authEmail, authCode);
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      setAuthToken(token);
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

  const startAnalysis = () => {
    const localJobId = `job-${Date.now()}`;
    updateProject({ analysisJobId: localJobId, rhythm: { ...project.rhythm, status: "queued", note: "解析ジョブを準備しています。全体ミックスと全利用可能ステムを入力として使用します。" } });
    if (apiSongIdRef.current && authToken) {
      void requestAnalysisJob(apiSongIdRef.current, authToken, project.confirmedStemParts ?? [])
        .then((job) => {
          updateProject({ analysisJobId: job?.id ?? localJobId, rhythm: { ...project.rhythm, status: "queued", note: "API解析ジョブを受け付けました。全体ミックスと確認済みステムを統合して処理します。" } });
        })
        .catch(() => {
          updateProject({ rhythm: { ...project.rhythm, status: "failed", note: "API解析ジョブを作成できませんでした。接続状態を確認してください。" } });
        });
      return;
    }
    window.setTimeout(() => updateProject({ rhythm: { ...project.rhythm, status: "analyzing", note: "10秒窓を重複させ、複数楽器・複数帯域のオンセット合意を計算しています。" } }), 350);
    window.setTimeout(() => updateProject({ rhythm: { ...createDemoAnalysis(project.durationSec, project.rhythm.globalBpm, project.rhythm.sampleRate), status: "needs_review", note: "デモ解析結果です。API接続時はサーバー解析ジョブの実測値を取り込みます。" } }), 1100);
  };

  return {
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
  };
}

export type PulseRoomSync = ReturnType<typeof usePulseRoomSync>;
