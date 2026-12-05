// [役割] docs/FILE_MAP.md（ファイル対応表）を作る。各ファイル1行目の「// [役割]」と import 文から自動生成する
//
//   node scripts/file-map.mjs           docs/FILE_MAP.md を書き直す
//   node scripts/file-map.mjs --check   最新でない・役割の書かれていないファイルがあれば失敗（テストから呼ぶ）
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "docs", "FILE_MAP.md");
const SOURCE = /\.(mjs|ts|tsx)$/;

/** Groups in reading order. The first matching prefix wins. */
const GROUPS = [
  ["サーバー：入口と設定", ["server/index.mjs", "server/config.mjs", "server/http.mjs", "server/auth.mjs"]],
  ["サーバー：API（URLごとの窓口）", ["server/routes/"]],
  ["サーバー：保存（曲・ジョブ・音源ファイル）", ["server/store.mjs", "server/mysql-store.mjs", "server/storage.mjs", "server/song-lock.mjs"]],
  ["サーバー：解析ジョブ", ["server/worker.mjs", "server/analysis-inputs.mjs", "server/audio-envelope.mjs", "server/pcm-bands.mjs", "server/analyze-pcm.mjs", "server/analysis-worker-entry.mjs", "server/rhythm-analysis.mjs", "server/beat-timing.mjs", "server/tempo-map.mjs", "server/variable-beat-grid.mjs", "server/stats.mjs", "server/chord-", "server/beat-features.mjs", "server/meter-analysis.mjs", "server/meter-map.mjs", "server/pulse-tracker.mjs", "server/tempo-octave.mjs", "server/stem-separation.mjs", "server/auto-stems.mjs", "server/contracts.mjs"]],
  ["サーバー：取り込み", ["server/youtube.mjs", "server/lyrics-align.mjs"]],
  ["サーバー：開発用ツール", ["server/tools/", "scripts/"]],
  ["画面：入口と型", ["src/main.tsx", "src/App.tsx", "src/vite-env.d.ts", "src/domain/"]],
  ["画面：各画面（components）", ["src/components/"]],
  ["画面：状態と処理（hooks）", ["src/hooks/"]],
  ["画面：計算とサーバー窓口（lib）", ["src/lib/"]],
];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "data" || name === "node_modules") continue;
      out.push(...walk(full));
    } else if (SOURCE.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const toRepo = (full) => relative(ROOT, full).split(sep).join("/");

function resolveImport(fromRepo, spec) {
  if (!spec.startsWith(".")) return { external: spec };
  const base = join(ROOT, dirname(fromRepo), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return { local: toRepo(candidate) };
  }
  return { local: toRepo(base) };
}

function parse(repoPath) {
  const text = readFileSync(join(ROOT, repoPath), "utf8");
  const firstLine = text.split(/\r?\n/, 1)[0];
  const role = firstLine.startsWith("// [役割] ") ? firstLine.slice("// [役割] ".length).trim() : null;
  const specs = new Set();
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?[^;'"]*?from\s*["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of text.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) specs.add(m[1]);
  const local = [];
  const external = [];
  for (const spec of specs) {
    const r = resolveImport(repoPath, spec);
    if (r.local) local.push(r.local);
    else external.push(r.external);
  }
  return { role, local: [...new Set(local)].sort(), external: [...new Set(external)].sort() };
}

export function buildFileMap() {
  const files = [...walk(join(ROOT, "server")), ...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))].map(toRepo).sort();
  const info = new Map(files.map((f) => [f, parse(f)]));
  const usedBy = new Map(files.map((f) => [f, []]));
  for (const [file, { local }] of info) for (const target of local) usedBy.get(target)?.push(file);

  const groupOf = (file) => GROUPS.findIndex(([, prefixes]) => prefixes.some((p) => file === p || file.startsWith(p)));
  const short = (f) => "`" + f.replace(/^(server|src)\//, "") + "`";
  const lines = [
    "# ファイル対応表（自動生成）",
    "",
    "> 手で編集しないでください。`node scripts/file-map.mjs` で作り直します（古いままだとテストが失敗します）。",
    "> 役割の文は、各ファイル1行目の `// [役割] …` から取っています。全体の流れは [ARCHITECTURE.md](ARCHITECTURE.md) を見てください。",
    "",
    "- **使う**：このファイルが import しているファイル",
    "- **使われる**：このファイルを import しているファイル",
    "- **外部**：Node 標準・npm パッケージ（`node:child_process` があるファイルは ffmpeg / yt-dlp を起動します）",
    "",
  ];
  const missingRole = [];
  GROUPS.forEach(([title], index) => {
    const members = files.filter((f) => groupOf(f) === index);
    if (!members.length) return;
    lines.push(`## ${title}`, "", "| ファイル | 役割 | 使う | 使われる | 外部 |", "|---|---|---|---|---|");
    for (const f of members) {
      const { role, local, external } = info.get(f);
      if (!role) missingRole.push(f);
      const cell = (list) => (list.length ? list.map(short).join(" ") : "—");
      lines.push(`| ${short(f)} | ${role ?? "**（役割が書かれていません）**"} | ${cell(local)} | ${cell(usedBy.get(f).sort())} | ${external.length ? external.map((e) => "`" + e + "`").join(" ") : "—"} |`);
    }
    lines.push("");
  });
  const ungrouped = files.filter((f) => groupOf(f) === -1);
  if (ungrouped.length) lines.push("## 未分類", "", ...ungrouped.map((f) => `- ${short(f)} ${info.get(f).role ?? ""}`), "");
  return { markdown: lines.join("\n"), missingRole, ungrouped };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const { markdown, missingRole, ungrouped } = buildFileMap();
  if (process.argv.includes("--check")) {
    const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8") : "";
    const problems = [];
    if (missingRole.length) problems.push(`1行目に「// [役割] …」がないファイル: ${missingRole.join(", ")}`);
    if (ungrouped.length) problems.push(`scripts/file-map.mjs の GROUPS に入っていないファイル: ${ungrouped.join(", ")}`);
    if (current !== markdown) problems.push("docs/FILE_MAP.md が古い。node scripts/file-map.mjs を実行してください");
    if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
    console.log("docs/FILE_MAP.md is up to date");
  } else {
    writeFileSync(OUTPUT, markdown);
    console.log(`wrote ${toRepo(OUTPUT)}`);
  }
}
