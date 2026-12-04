// [役割] サーバーの入口。設定・保存先・認証・ワーカー・各ルートを組み立てて起動するだけ（処理は持たない）
// Entry point: wiring only. Behaviour lives in config / http / auth / store / worker / routes.
import { createServer } from "node:http";
import { dirname } from "node:path";
import { loadConfig, productionProblems } from "./config.mjs";
import { createHeaders, notFound, sendJson } from "./http.mjs";
import { createAuth } from "./auth.mjs";
import { createConfiguredStore } from "./store.mjs";
import { createConfiguredStorage } from "./storage.mjs";
import { createWorker } from "./worker.mjs";
import { createAuthRoutes } from "./routes/auth.mjs";
import { createFileRoutes } from "./routes/files.mjs";
import { createAssetRoutes } from "./routes/assets.mjs";
import { createSongRoutes } from "./routes/songs.mjs";
import { createJobRoutes } from "./routes/jobs.mjs";
import { createStaticRoutes } from "./routes/static.mjs";

const config = loadConfig();
const problems = productionProblems(config);
if (problems.length > 0) { for (const problem of problems) console.error(`[config] ${problem}`); process.exit(1); }

const baseHeaders = createHeaders(config);
const auth = createAuth(config);
const store = createConfiguredStore({ dataFile: config.dataFile, databaseUrl: config.databaseUrl });
const storage = createConfiguredStorage({ rootDir: dirname(config.dataFile), manusApiUrl: config.manusApiUrl, manusApiKey: config.manusApiKey });
const worker = createWorker({ getStore: () => store.data, persistStore: () => store.persist(), storage, ffprobePath: config.ffprobePath, ffmpegPath: config.ffmpegPath, maxAttempts: config.jobMaxAttempts, maxSongBytes: config.maxSongBytes, maxTotalBytes: config.maxTotalBytes });

const ctx = { config, store, storage, auth, worker };
const handleAuthRoutes = createAuthRoutes(ctx);
const handleFileRoutes = createFileRoutes(ctx);
const handleSongRoutes = createSongRoutes({ ...ctx, handleAssetRoutes: createAssetRoutes(ctx) });
const handleJobRoutes = createJobRoutes(ctx);
const handleStaticRoutes = createStaticRoutes(ctx);

async function handle(request, response) {
  response.pulseHeaders = baseHeaders(request);
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      ...response.pulseHeaders,
      "access-control-allow-methods": "GET,HEAD,POST,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type, authorization, range, x-file-name, x-asset-kind, x-stem-part",
      "access-control-max-age": "600",
    });
    response.end();
    return;
  }
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const parts = url.pathname.split("/").filter(Boolean);

  // Public routes (no Bearer): health, login, signed file URLs, and the screen itself
  // (the app shows its own login form; every /api data route below still needs a session).
  if (await handleAuthRoutes(request, response, url, parts)) return;
  if (await handleFileRoutes(request, response, url, parts)) return;
  if (await handleStaticRoutes(request, response, url)) return;

  if (!auth.requireSession(request, response)) return;
  if (await handleSongRoutes(request, response, url, parts)) return;
  if (await handleJobRoutes(request, response, url, parts)) return;
  notFound(response);
}

await store.load();
await worker.recover();
const server = createServer((request, response) => {
  handle(request, response).catch((error) => { console.error(error); if (!response.headersSent) sendJson(response, 500, { error: "internal_error" }); else response.destroy(); });
});
server.listen(config.port, config.host, () => {
  worker.kick();
  console.log(`PulseRoom API listening on http://${config.host}:${config.port}${config.isProduction ? " (production)" : ""} [store=${store.kind}, storage=${storage.kind}]`);
  console.log(config.authEnabled ? `Allowlist auth enabled for ${config.allowedEmails.size} configured email(s).` : "Allowlist auth is not configured; local development mode is active (bound to 127.0.0.1 only).");
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    server.close(() => {
      void store.close?.().finally(() => process.exit(0));
    });
  });
}
