// [役割] ログイン判定・セッショントークン・署名付きファイルURL・ログイン試行回数の制限
// Session tokens, signed file-URL tokens, and login throttling.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sendJson } from "./http.mjs";

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function safeEqual(a, b) {
  const left = createHash("sha256").update(String(a)).digest();
  const right = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(left, right);
}

export function createAuth(config) {
  const fileSecret = createHash("sha256").update(`${config.authSecret || randomBytes(32).toString("hex")}:pulseroom-file-urls`).digest();
  const sign = (value) => createHmac("sha256", config.authSecret).update(value).digest("base64url");
  const signFile = (value) => createHmac("sha256", fileSecret).update(value).digest("base64url");
  const loginFailures = new Map();
  const sessionTtlMs = config.sessionTtlMs ?? 1000 * 60 * 60 * 24 * 30;

  // A personal code wins over the shared one; a user with a personal code cannot use the shared code.
  const codeFor = (email) => config.loginCodes?.get(email) ?? config.devLoginCode ?? "";
  // Sessions carry a keyed fingerprint of the code they were issued with, so changing a code logs that user out.
  const codeKey = (email) => createHmac("sha256", config.authSecret).update(`code:${email}:${codeFor(email)}`).digest("base64url").slice(0, 16);

  function verifyLogin(email, code) {
    const expected = codeFor(email);
    const codeOk = expected.length > 0 && safeEqual(code, expected);
    return config.allowedEmails.has(email) && codeOk;
  }
  function createSession(email) {
    const payload = encode({ email, exp: Date.now() + sessionTtlMs, k: codeKey(email) });
    return `${payload}.${sign(payload)}`;
  }
  function readSession(request) {
    const header = request.headers.authorization ?? "";
    if (!header.startsWith("Bearer ") || !config.authEnabled) return null;
    const [payload, signature] = header.slice("Bearer ".length).split(".");
    if (!payload || !signature) return null;
    try {
      if (!safeEqual(signature, sign(payload))) return null;
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (typeof data.email !== "string" || !config.allowedEmails.has(data.email) || Number(data.exp) < Date.now()) return null;
      if (typeof data.k !== "string" || !safeEqual(data.k, codeKey(data.email))) return null;
      return { email: data.email };
    } catch { return null; }
  }
  function requireSession(request, response) {
    if (!config.authEnabled) return { email: "local-dev" };
    const session = readSession(request);
    if (!session) {
      sendJson(response, 401, { error: "unauthorized", message: "許可されたメールアドレスでログインしてください" });
      return null;
    }
    return session;
  }

  function createFileToken(songId, assetId) {
    const expiresAt = Date.now() + config.signedUrlTtlSec * 1000;
    const payload = encode({ s: songId, a: assetId, e: expiresAt });
    return { token: `${payload}.${signFile(payload)}`, expiresAt };
  }
  function readFileToken(token) {
    const [payload, signature] = String(token).split(".");
    if (!payload || !signature || !safeEqual(signature, signFile(payload))) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (typeof data.s !== "string" || typeof data.a !== "string" || !(Number(data.e) > Date.now())) return null;
      return { songId: data.s, assetId: data.a };
    } catch { return null; }
  }

  function clientIp(request) {
    const forwarded = config.trustProxy ? String(request.headers["x-forwarded-for"] ?? "").split(",")[0].trim() : "";
    return forwarded || request.socket.remoteAddress || "unknown";
  }
  function loginBlockedFor(ip) {
    const entry = loginFailures.get(ip);
    if (!entry) return 0;
    if (entry.resetAt <= Date.now()) { loginFailures.delete(ip); return 0; }
    return entry.count >= config.loginMaxFailures ? Math.ceil((entry.resetAt - Date.now()) / 1000) : 0;
  }
  function recordLoginFailure(ip) {
    const entry = loginFailures.get(ip);
    if (!entry || entry.resetAt <= Date.now()) loginFailures.set(ip, { count: 1, resetAt: Date.now() + config.loginWindowMs });
    else entry.count += 1;
  }

  return { verifyLogin, createSession, readSession, requireSession, createFileToken, readFileToken, clientIp, loginBlockedFor, recordLoginFailure, clearLoginFailures: (ip) => loginFailures.delete(ip) };
}
