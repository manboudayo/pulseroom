// [役割] HTTPの共通処理（ヘッダー・JSON送信・本文の読み取り）。業務ロジックは持たない
// HTTP helpers shared by all routes. No business logic here.

function corsHeaders(config, request) {
  const headers = { vary: "Origin" };
  const origin = request.headers.origin;
  if (config.allowedOrigins.size === 0) {
    if (!config.isProduction && !config.sameOrigin) headers["access-control-allow-origin"] = "*";
  } else if (origin && config.allowedOrigins.has(origin)) {
    headers["access-control-allow-origin"] = origin;
  }
  return headers;
}

export function createHeaders(config) {
  return function baseHeaders(request) {
    const headers = {
      ...corsHeaders(config, request),
      "access-control-expose-headers": "content-length, content-range, accept-ranges",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "cross-origin-resource-policy": "cross-origin",
    };
    const forwardedHttps = config.trustProxy && request.headers["x-forwarded-proto"] === "https";
    if (config.isProduction || forwardedHttps) headers["strict-transport-security"] = "max-age=31536000";
    return headers;
  };
}

export function sendJson(response, status, payload, extraHeaders = {}) {
  response.writeHead(status, { ...response.pulseHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders });
  response.end(JSON.stringify(payload));
}
export function notFound(response) { sendJson(response, 404, { error: "not_found" }); }
export function badRequest(response, message) { sendJson(response, 400, { error: "bad_request", message }); }

export async function readJson(request, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("json_too_large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function safeFileName(name) {
  const normalized = String(name || "upload.bin").replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  return normalized || "upload.bin";
}

export function publicBase(config, request) {
  if (config.publicApiUrl) return config.publicApiUrl;
  const proto = config.trustProxy && request.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  return `${proto}://${request.headers.host ?? "localhost"}`;
}
