// [役割] YouTube の単一動画URLの検証と、yt-dlp による音声の取り込み
import { execFile } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"]);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function validateYouTubeUrl(value) {
  if (typeof value !== "string" || value.length > 500) return { error: "youtube_url_invalid" };
  let parsed;
  try { parsed = new URL(value); } catch { return { error: "youtube_url_invalid" }; }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !YOUTUBE_HOSTS.has(host)) return { error: "youtube_url_not_allowed" };
  const isShortHost = host === "youtu.be";
  let videoId = "";
  if (isShortHost) {
    if (parsed.pathname.split("/").filter(Boolean).length !== 1) return { error: "youtube_url_invalid" };
    videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    if ([...parsed.searchParams.keys()].some((key) => key !== "si")) return { error: "youtube_playlist_not_allowed" };
  } else if (parsed.pathname === "/watch") {
    videoId = parsed.searchParams.get("v") ?? "";
    if ([...parsed.searchParams.keys()].some((key) => key !== "v")) return { error: "youtube_playlist_not_allowed" };
  } else {
    const match = parsed.pathname.match(/^\/(shorts|live|embed)\/([^/]+)$/);
    if (!match || parsed.search) return { error: "youtube_url_invalid" };
    videoId = match[2];
  }
  if (!VIDEO_ID.test(videoId)) return { error: "youtube_url_invalid" };
  return { url: `https://www.youtube.com/watch?v=${videoId}`, videoId };
}

function runYtDlp(path, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(path, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === "ENOENT") { const failure = new Error("yt_dlp_not_found"); failure.fatal = true; failure.detail = "yt-dlp が見つかりません"; reject(failure); return; }
        const failure = new Error(error.killed ? "youtube_download_timeout" : "youtube_download_failed");
        failure.fatal = true;
        failure.detail = String(stderr || stdout || error.message).slice(-500);
        reject(failure);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export async function downloadYouTubeAudio({ url, tempRoot, ytDlpPath = "yt-dlp", maxBytes, timeoutMs = 10 * 60 * 1000 }) {
  const checked = validateYouTubeUrl(url);
  if (checked.error) { const error = new Error(checked.error); error.fatal = true; throw error; }
  const jobDir = join(tempRoot, `youtube-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(jobDir, { recursive: true });
  try {
    const outputTemplate = join(jobDir, "download.%(ext)s");
    const maxMiB = Math.max(1, Math.floor(maxBytes / (1024 * 1024)));
    await runYtDlp(ytDlpPath, ["--no-playlist", "--no-progress", "--restrict-filenames", "--max-filesize", `${maxMiB}M`, "-f", "bestaudio/best", "-o", outputTemplate, checked.url], timeoutMs);
    const files = (await readdir(jobDir)).filter((name) => name.startsWith("download.") && !name.endsWith(".part"));
    if (files.length !== 1) { const error = new Error("youtube_audio_missing"); error.fatal = true; throw error; }
    const filePath = join(jobDir, files[0]);
    const bytes = (await stat(filePath)).size;
    if (bytes <= 0 || bytes > maxBytes) { const error = new Error("youtube_file_too_large"); error.fatal = true; throw error; }
    return { filePath, fileName: files[0], bytes, cleanup: () => rm(jobDir, { recursive: true, force: true }) };
  } catch (error) {
    await rm(jobDir, { recursive: true, force: true });
    throw error;
  }
}
