// [役割] API: /api/jobs/<id>（解析ジョブの状態）と /api/jobs/<id>/retry（再試行）
import { notFound, sendJson } from "../http.mjs";
import { analysisInputAssetIds, analysisRevision } from "../analysis-inputs.mjs";

export function createJobRoutes({ store, worker }) {
  return async function handleJobRoutes(request, response, _url, parts) {
    if (!(parts[0] === "api" && parts[1] === "jobs" && parts[2])) return false;
    const job = store.data.jobs.find((item) => item.id === parts[2]);
    if (request.method === "POST" && parts[3] === "retry" && parts.length === 4) {
      if (!job) { notFound(response); return true; }
      if (job.status !== "failed") { sendJson(response, 409, { error: "job_not_failed" }); return true; }
      const song = store.data.songs.find((item) => item.id === job.songId);
      if (!song) { notFound(response); return true; }
      Object.assign(job, { status: "queued", progress: 0, attempts: 0, analysisRevision: analysisRevision(song), inputAssetIds: analysisInputAssetIds(song), error: null, errorDetail: null, finishedAt: null, updatedAt: new Date().toISOString() });
      await store.persist();
      worker.kick();
      sendJson(response, 202, { job });
      return true;
    }
    if (request.method === "GET" && parts.length === 3) {
      if (!job) { notFound(response); return true; }
      sendJson(response, 200, { job });
      return true;
    }
    return false;
  };
}
