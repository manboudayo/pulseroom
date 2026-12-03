import { join } from "node:path";

const csv = (value) => String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
const intEnv = (env, name, fallback) => { const value = Number(env[name]); return Number.isFinite(value) && value > 0 ? value : fallback; };
const isSameOriginMode = (env) => env.PULSEROOM_SAME_ORIGIN === "1";

export const ASSET_KINDS = new Set(["audio", "image", "lyrics", "analysis", "other"]);
export const STEM_PARTS = new Set(["mix", "vocal", "drums", "bass", "guitar", "piano", "synth", "strings", "other"]);
export const INLINE_MIME = /^(audio\/[a-z0-9.+-]+|image\/(png|jpeg|webp|gif))$/;

export function loadConfig(env = process.env) {
  const allowedEmails = new Set(csv(env.PULSEROOM_ALLOWED_EMAILS).map((email) => email.toLowerCase()));
  const authSecret = env.PULSEROOM_AUTH_SECRET ?? "";
  const authEnabled = allowedEmails.size > 0 && authSecret.length >= 32;
  return {
    isProduction: env.PULSEROOM_ENV === "production",
    // WebDev containers provide PORT; local development keeps the existing 8787 default.
    port: Number(env.PORT ?? env.PULSEROOM_API_PORT ?? 8787),
    host: env.PULSEROOM_API_HOST ?? (authEnabled ? "0.0.0.0" : "127.0.0.1"),
    dataFile: env.PULSEROOM_DATA_FILE ?? join(process.cwd(), "server", "data", "pulseroom.json"),
    databaseUrl: env.DATABASE_URL ?? "",
    manusApiUrl: (env.MANUS_API_URL ?? "").replace(/\/+$/, ""),
    manusApiKey: env.MANUS_API_KEY ?? "",
    allowedEmails,
    allowedOrigins: new Set(csv(env.PULSEROOM_ALLOWED_ORIGINS)),
    sameOrigin: isSameOriginMode(env),
    authSecret,
    devLoginCode: env.PULSEROOM_DEV_LOGIN_CODE ?? "",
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
  if (config.devLoginCode.length < 12) problems.push("PULSEROOM_DEV_LOGIN_CODE は12文字以上にしてください(本番ではメール/OAuthへ置き換える前提の暫定値)");
  return problems;
}
