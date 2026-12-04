// [役割] 環境変数を読んで設定にまとめる。本番で足りない設定があれば起動を止める
import { join } from "node:path";

const csv = (value) => String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const intEnv = (env, name, fallback) => { const value = Number(env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };
const isSameOriginMode = (env) => env.PULSEROOM_SAME_ORIGIN === "1";
// "email:code,email2:code2" → Map(email → code). The code may itself contain ":" (only the first one splits).
export function parseLoginCodes(value) {
  const codes = new Map();
  for (const entry of csv(value)) {
    const at = entry.indexOf(":");
    if (at <= 0) continue;
    const email = entry.slice(0, at).trim().toLowerCase();
    const code = entry.slice(at + 1).trim();
    if (email && code) codes.set(email, code);
  }
  return codes;
}

export const ASSET_KINDS = new Set(["audio", "image", "lyrics", "analysis", "other"]);
export const STEM_PARTS = new Set(["mix", "vocal", "drums", "bass", "guitar", "piano", "synth", "strings", "other"]);
export const INLINE_MIME = /^(audio\/[a-z0-9.+-]+|image\/(png|jpeg|webp|gif))$/;

export function loadConfig(env = process.env) {
  const loginCodes = parseLoginCodes(env.PULSEROOM_LOGIN_CODES);
  // Everyone with a personal code is allowed too, so adding a friend only needs one variable.
  const allowedEmails = new Set([...csv(env.PULSEROOM_ALLOWED_EMAILS).map((email) => email.toLowerCase()), ...loginCodes.keys()]);
  const authSecret = env.PULSEROOM_AUTH_SECRET ?? "";
  const authEnabled = allowedEmails.size > 0 && authSecret.length >= 32;
  return {
    isProduction: env.PULSEROOM_ENV === "production",
    // WebDev containers provide PORT; local development keeps the existing 8787 default.
    port: Number(env.PORT ?? env.PULSEROOM_API_PORT ?? 8787),
    host: env.PULSEROOM_API_HOST ?? (authEnabled ? "0.0.0.0" : "127.0.0.1"),
    dataFile: env.PULSEROOM_DATA_FILE ?? join(process.cwd(), "server", "data", "pulseroom.json"),
    // Built frontend (vite build). Served by routes/static.mjs when present.
    staticDir: env.PULSEROOM_STATIC_DIR ?? join(process.cwd(), "dist"),
    databaseUrl: env.DATABASE_URL ?? "",
    manusApiUrl: (env.MANUS_API_URL ?? "").replace(/\/+$/, ""),
    manusApiKey: env.MANUS_API_KEY ?? "",
    allowedEmails,
    allowedOrigins: new Set(csv(env.PULSEROOM_ALLOWED_ORIGINS)),
    sameOrigin: isSameOriginMode(env),
    authSecret,
    devLoginCode: env.PULSEROOM_DEV_LOGIN_CODE ?? "",
    loginCodes,
    sessionTtlMs: intEnv(env, "PULSEROOM_SESSION_TTL_DAYS", 30) * 24 * 60 * 60 * 1000,
    authEnabled,
    trustProxy: env.PULSEROOM_TRUST_PROXY === "1",
    publicApiUrl: (env.PULSEROOM_PUBLIC_API_URL ?? "").replace(/\/+$/, ""),
    maxUploadBytes: intEnv(env, "PULSEROOM_MAX_UPLOAD_BYTES", 250 * 1024 * 1024),
    maxSongBytes: intEnv(env, "PULSEROOM_MAX_SONG_BYTES", 1024 * 1024 * 1024),
    maxTotalBytes: intEnv(env, "PULSEROOM_MAX_TOTAL_BYTES", 10 * 1024 * 1024 * 1024),
    maxJsonBytes: 5 * 1024 * 1024,
    signedUrlTtlSec: intEnv(env, "PULSEROOM_SIGNED_URL_TTL_SEC", 3600),
    jobMaxAttempts: intEnv(env, "PULSEROOM_JOB_MAX_ATTEMPTS", 3),
    youtubeDownloadTimeoutMs: intEnv(env, "PULSEROOM_YOUTUBE_TIMEOUT_MS", 10 * 60 * 1000),
    ytDlpPath: env.PULSEROOM_YTDLP_PATH ?? "yt-dlp",
    ffprobePath: env.PULSEROOM_FFPROBE_PATH ?? "ffprobe",
    ffmpegPath: env.PULSEROOM_FFMPEG_PATH ?? "ffmpeg",
    loginMaxFailures: 5,
    loginWindowMs: 10 * 60 * 1000,
  };
}

export function productionProblems(config) {
  if (!config.isProduction) return [];
  const problems = [];
  if (!config.authEnabled) problems.push("PULSEROOM_ALLOWED_EMAILS と 32文字以上の PULSEROOM_AUTH_SECRET が必要です");
  const needsOriginAllowlist = config.allowedOrigins.size === 0 && !config.sameOrigin;
  if (needsOriginAllowlist) problems.push("PULSEROOM_ALLOWED_ORIGINS(FrontendのOrigin)が必要です（同一Origin構成ではPULSEROOM_SAME_ORIGIN=1を設定）");
  const sharedCodeUsers = [...config.allowedEmails].filter((email) => !config.loginCodes.has(email));
  if ((sharedCodeUsers.length > 0 || config.loginCodes.size === 0) && config.devLoginCode.length < 12) problems.push("PULSEROOM_DEV_LOGIN_CODE は12文字以上にしてください(個別コードのないユーザーが共通コードでログインします)");
  const shortCodes = [...config.loginCodes].filter(([, code]) => code.length < 12).map(([email]) => email);
  if (shortCodes.length > 0) problems.push(`PULSEROOM_LOGIN_CODES のコードは12文字以上にしてください: ${shortCodes.join(", ")}`);
  return problems;
}
