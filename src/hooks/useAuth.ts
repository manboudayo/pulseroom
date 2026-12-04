// [役割] ログイン状態の管理と、ログイン期限の自動延長（/api/auth/refresh）
import { useEffect, useRef, useState } from "react";
import { loginOnServer, refreshSessionOnServer } from "../lib/api";

const AUTH_TOKEN_KEY = "pulseroom:auth-token";
/** While the app stays open, renew the session this often so it never runs out. */
const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** Login form state and the session token kept in localStorage. */
export function useAuth({ onLogin, onLogout }: { onLogin: () => void; onLogout: () => void }) {
  const [authToken, setAuthToken] = useState<string | null>(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const justLoggedInRef = useRef(false);

  const login = async () => {
    setBusy(true);
    setError("");
    try {
      const token = await loginOnServer(email, code);
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      justLoggedInRef.current = true;
      setAuthToken(token);
      onLogin();
      setCode("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "ログインに失敗しました。");
    } finally {
      setBusy(false);
    }
  };

  // Sliding session: renew on open and periodically, so a friend who opens the app
  // at least once per PULSEROOM_SESSION_TTL_DAYS never has to type the code again.
  const onLogoutRef = useRef(onLogout);
  onLogoutRef.current = onLogout;
  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    const renew = async () => {
      const result = await refreshSessionOnServer(authToken);
      if (cancelled || result === "offline") return;
      if (result === null) {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        setAuthToken(null);
        setError("ログインの有効期限が切れました。もう一度ログインしてください。");
        onLogoutRef.current();
        return;
      }
      if (result !== authToken) {
        localStorage.setItem(AUTH_TOKEN_KEY, result);
        justLoggedInRef.current = true; // next renewal after the interval, not immediately
        setAuthToken(result);
      }
    };
    // Renew right away only for a token restored from storage, not one just issued.
    const timer = window.setTimeout(renew, justLoggedInRef.current ? REFRESH_INTERVAL_MS : 0);
    justLoggedInRef.current = false;
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [authToken]);

  const logout = () => {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    setAuthToken(null);
    onLogout();
  };

  return { authToken, email, setEmail, code, setCode, error, busy, login, logout };
}
