// [役割] 画面（vite build の dist/）の配信。/api 以外のパスはすべてここ（ページのパスは index.html）
// Serves the built frontend (vite build → dist/) from the API server, so one container
// is the whole app: /api/* goes to the API routes, everything else to the screen.
// Optional: when dist/ is missing (API-only container, or WebDev hybrid hosting the
// static build separately) this route stays out of the way and /api keeps working.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/** Resolve a URL path inside root; null if it escapes root. */
export function resolveInside(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes("\0")) return null;
  const target = normalize(join(root, decoded));
  const base = normalize(root.endsWith(sep) ? root : root + sep);
  return target === normalize(root) || target.startsWith(base) ? target : null;
}

async function fileSize(path) {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

export function createStaticRoutes({ config }) {
  const root = config.staticDir;
  let available = null; // checked lazily, once

  return async function handleStaticRoutes(request, response, url) {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return false;
    if (available === null) available = (await fileSize(join(root, "index.html"))) !== null;
    if (!available) return false;

    let path = url.pathname === "/" ? null : resolveInside(root, url.pathname);
    let size = path ? await fileSize(path) : null;
    const isAssetRequest = extname(url.pathname) !== "";
    if (size === null) {
      // A missing file with an extension is a real 404; a page path is the SPA → index.html.
      if (isAssetRequest && url.pathname !== "/") return false;
      path = join(root, "index.html");
      size = await fileSize(path);
      if (size === null) return false;
    }
    const isHtml = path.endsWith(".html");
    const hashedAsset = path.includes(`${sep}assets${sep}`);
    response.writeHead(200, {
      ...response.pulseHeaders,
      "content-type": MIME[extname(path).toLowerCase()] ?? "application/octet-stream",
      "content-length": String(size),
      // Vite puts content-hashed files in assets/: cache them forever; never cache the HTML shell.
      "cache-control": hashedAsset ? "public, max-age=31536000, immutable" : isHtml ? "no-cache" : "public, max-age=3600",
      ...(isHtml ? { "x-frame-options": "DENY" } : {}),
    });
    if (request.method === "HEAD") { response.end(); return true; }
    createReadStream(path).on("error", () => response.destroy()).pipe(response);
    return true;
  };
}
