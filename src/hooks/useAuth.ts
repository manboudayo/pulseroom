import { useState } from "react";
import { loginOnServer } from "../lib/api";

const AUTH_TOKEN_KEY = "pulseroom:auth-token";

/** Login form state and the session token kept in localStorage. */
export function useAuth({ onLogin, onLogout }: { onLogin: () => void; onLogout: () => void }) {
  const [authToken, setAuthToken] = useState<string | null>(() => localStorage.getItem(AUTH_TOKEN_KEY));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const login = async () => {
    setBusy(true);
    setError("");
    try {
      const token = await loginOnServer(email, code);
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      setAuthToken(token);
      onLogin();
      setCode("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "ログインに失敗しました。");
    } finally {
      setBusy(false);
    }
  };

  const logout = () => {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    setAuthToken(null);
    onLogout();
  };

  return { authToken, email, setEmail, code, setCode, error, busy, login, logout };
}
