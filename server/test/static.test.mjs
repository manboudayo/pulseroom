import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStaticRoutes, resolveInside } from "../routes/static.mjs";

let dir; let base; let server;
const handlerFor = (staticDir) => createStaticRoutes({ config: { staticDir } });

async function serve(handler) {
  const s = createServer((req, res) => {
    res.pulseHeaders = { "x-test": "1" };
    handler(req, res, new URL(req.url, "http://x")).then((handled) => { if (!handled) { res.writeHead(599); res.end(); } });
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { s, url: `http://127.0.0.1:${s.address().port}` };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "static-"));
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), "<!doctype html><title>PulseRoom</title>");
  await writeFile(join(dir, "assets", "app-abc123.js"), "console.log(1)");
  await writeFile(join(dir, "favicon.svg"), "<svg/>");
  ({ s: server, url: base } = await serve(handlerFor(dir)));
});
after(async () => { server?.close(); await rm(dir, { recursive: true, force: true }); });

test("serves index.html at / with no-cache and the base security headers", async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.equal(res.headers.get("cache-control"), "no-cache");
  assert.equal(res.headers.get("x-test"), "1");
  assert.match(await res.text(), /PulseRoom/);
});

test("hashed assets are cached immutably with the right type", async () => {
  const res = await fetch(`${base}/assets/app-abc123.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /javascript/);
  assert.match(res.headers.get("cache-control"), /immutable/);
});

test("page paths fall back to the SPA; missing files with an extension are not swallowed", async () => {
  assert.match(await (await fetch(`${base}/practice`)).text(), /PulseRoom/);
  assert.equal((await fetch(`${base}/assets/missing.js`)).status, 599);
});

test("/api is never served by the static route", async () => {
  assert.equal((await fetch(`${base}/api/health`)).status, 599);
  assert.equal((await fetch(`${base}/api`)).status, 599);
});

test("path traversal cannot escape the static directory", async () => {
  assert.equal(resolveInside("/srv/dist", "/../etc/passwd"), null);
  assert.equal(resolveInside("/srv/dist", "/%2e%2e/%2e%2e/etc/passwd"), null);
  assert.equal(resolveInside("/srv/dist", "/a%00.js"), null);
  assert.equal(resolveInside("/srv/dist", "/%E0%A4%A"), null);
  assert.equal(resolveInside("/srv/dist", "/assets/x.js"), "/srv/dist/assets/x.js");
  const res = await fetch(`${base}/..%2f..%2fetc%2fpasswd`);
  assert.notEqual(res.status, 200);
});

test("HEAD sends headers only; POST is ignored", async () => {
  const head = await fetch(`${base}/favicon.svg`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "6");
  assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 599);
});

test("without a built dist/ the route stays out of the way (API-only container)", async () => {
  const { s, url } = await serve(handlerFor(join(dir, "does-not-exist")));
  try {
    assert.equal((await fetch(`${url}/`)).status, 599);
  } finally {
    s.close();
  }
});
