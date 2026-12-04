// [役割] API: /api/health ・ /api/auth/status ・ /api/auth/login ・ /api/auth/refresh
import { badRequest, readJson, sendJson } from "../http.mjs";

export function createAuthRoutes({ config, auth, store, storage }) {
  return async function handleAuthRoutes(request, response, url) {
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, { ok: true, service: "pulseroom-api", auth: config.authEnabled ? "allowlist" : "not-configured", store: store?.kind ?? "json", storage: storage?.kind ?? "local", time: new Date().toISOString() });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/auth/status") {
      const session = auth.readSession(request);
      sendJson(response, 200, { enabled: config.authEnabled, authenticated: Boolean(session), email: session?.email ?? null });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/auth/login") {
      if (!config.authEnabled) { sendJson(response, 503, { error: "auth_not_configured", message: "PULSEROOM_ALLOWED_EMAILS と PULSEROOM_AUTH_SECRET を設定してください" }); return true; }
      const ip = auth.clientIp(request);
      const retryAfter = auth.loginBlockedFor(ip);
      if (retryAfter > 0) { sendJson(response, 429, { error: "too_many_attempts", message: "試行回数が多すぎます。しばらく待ってください" }, { "retry-after": String(retryAfter) }); return true; }
      let body;
      try { body = await readJson(request, config.maxJsonBytes); } catch { badRequest(response, "JSON body is invalid"); return true; }
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const code = typeof body.code === "string" ? body.code : "";
      if (!auth.verifyLogin(email, code)) { auth.recordLoginFailure(ip); sendJson(response, 401, { error: "invalid_login" }); return true; }
      auth.clearLoginFailures(ip);
      sendJson(response, 200, { token: auth.createSession(email), email });
      return true;
    }
    // Sliding session: the client calls this on startup to get a fresh 30-day token while the old one is still valid.
    if (request.method === "POST" && url.pathname === "/api/auth/refresh") {
      const session = auth.readSession(request);
      if (!session) { sendJson(response, 401, { error: "unauthorized" }); return true; }
      sendJson(response, 200, { token: auth.createSession(session.email), email: session.email });
      return true;
    }
    return false;
  };
}
