// [役割] 解析に使う音源（メイン＋確認済みステム）の選び方と、入力が変わったかの判定
// Shared analysis input identity helpers. The worker and job snapshots must use
// exactly the same target selection rule.
export function selectAnalysisTargets(song) {
  const main = [...(song.assets ?? [])].reverse().find((asset) => asset.kind === "audio" && asset.storageKey);
  const stems = (song.stems ?? []).filter((stem) => stem.storageKey);
  return [
    main ? { label: "main", asset: main } : null,
    ...stems.map((asset) => ({ label: asset.part, asset })),
  ].filter(Boolean);
}

export function analysisInputAssetIds(song) {
  return selectAnalysisTargets(song).map(({ asset }) => asset.id);
}

export function analysisRevision(song) {
  const value = Number(song.analysisRevision);
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

export function bumpAnalysisRevision(song) {
  song.analysisRevision = analysisRevision(song) + 1;
  return song.analysisRevision;
}

export function sameAnalysisInputs(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  return left.every((id, index) => id === right[index]);
}

export function supersedeAnalysisJobs(store, song, reason = "analysis_input_changed") {
  const finishedAt = new Date().toISOString();
  let changed = false;
  const supersededIds = [];
  for (const job of store.data.jobs) {
    if (job.songId !== song.id || !["queued", "running"].includes(job.status)) continue;
    Object.assign(job, {
      status: "superseded",
      error: reason,
      finishedAt,
      updatedAt: finishedAt,
    });
    changed = true;
    supersededIds.push(job.id);
  }
  if (song.analysisJobId && supersededIds.includes(song.analysisJobId)) song.analysisJobId = null;
  return { changed, supersededIds };
}
