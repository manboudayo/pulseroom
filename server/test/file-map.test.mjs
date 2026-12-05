// Keeps the wiring docs true: docs/FILE_MAP.md is regenerated from the code, every source
// file states its role, and every server call in src/lib/api.ts is in docs/ARCHITECTURE.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("docs/FILE_MAP.md is up to date and every file has a [役割] line", () => {
  const run = spawnSync(process.execPath, ["scripts/file-map.mjs", "--check"], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("every server call in src/lib/api.ts is listed in docs/ARCHITECTURE.md", () => {
  const api = readFileSync(`${root}src/lib/api.ts`, "utf8");
  const architecture = readFileSync(`${root}docs/ARCHITECTURE.md`, "utf8");
  const calls = [...api.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 10);
  const missing = calls.filter((name) => !architecture.includes("`" + name + "`"));
  assert.deepEqual(missing, [], "add these to the API table in docs/ARCHITECTURE.md");
});

test("every PULSEROOM_* environment variable the code reads is listed in docs/DEPLOY.md", () => {
  const found = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = `${dir}${name}`;
      if (statSync(full).isDirectory()) { if (name !== "test" && name !== "data" && name !== "node_modules") walk(`${full}/`); continue; }
      if (/\.(mjs|ts|tsx)$/.test(name)) for (const m of readFileSync(full, "utf8").matchAll(/PULSEROOM_[A-Z0-9_]+/g)) found.add(m[0]);
    }
  };
  walk(`${root}server/`);
  walk(`${root}src/`);
  const docs = readFileSync(`${root}docs/DEPLOY.md`, "utf8") + readFileSync(`${root}README.md`, "utf8");
  const missing = [...found].filter((name) => !docs.includes(name));
  assert.deepEqual(missing, [], `docs/DEPLOY.md に載っていない環境変数: ${missing.join(", ")}`);
});
