import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { buildMySqlPoolConfig, createMySqlStore } from "../mysql-store.mjs";
import { createConfiguredStorage, createManusPrivateStorage } from "../storage.mjs";

test("buildMySqlPoolConfig enforces idleTimeout < 340s and maxIdle < connectionLimit", () => {
  const cloud = buildMySqlPoolConfig("mysql://user:p%40ss@db.example.com:4000/pulseroom?ssl=true");
  assert.equal(cloud.host, "db.example.com");
  assert.equal(cloud.port, 4000);
  assert.equal(cloud.user, "user");
  assert.equal(cloud.password, "p@ss");
  assert.equal(cloud.database, "pulseroom");
  assert.ok(cloud.idleTimeout > 0 && cloud.idleTimeout < 340_000);
  assert.ok(cloud.maxIdle < cloud.connectionLimit);
  assert.ok(cloud.ssl);

  const local = buildMySqlPoolConfig("mysql://root:secret@127.0.0.1:3306/testdb");
  assert.equal(local.ssl, undefined);
});

test("createMySqlStore runs idempotent schema init, round-trips songs/jobs, and retries lost connections once", async () => {
  const tables = { songs: new Map(), jobs: new Map() };
  let failNextQueryOnce = true;

  const execQuery = async (sql, params = []) => {
    if (failNextQueryOnce && /SELECT payload FROM pulseroom_songs/i.test(sql)) {
      failNextQueryOnce = false;
      const err = new Error("Connection lost: The server closed the connection.");
      err.code = "PROTOCOL_CONNECTION_LOST";
      throw err;
    }
    if (/CREATE TABLE|INSERT IGNORE/i.test(sql)) return [[], []];
    if (/SELECT payload FROM pulseroom_songs/i.test(sql)) {
      return [[...tables.songs.values()].map((payload) => ({ payload })), []];
    }
    if (/SELECT payload FROM pulseroom_jobs/i.test(sql)) {
      return [[...tables.jobs.values()].map((payload) => ({ payload })), []];
    }
    if (/INSERT INTO pulseroom_songs/i.test(sql)) {
      tables.songs.set(params[0], params[4]);
      return [{ affectedRows: 1 }, []];
    }
    if (/DELETE FROM pulseroom_songs WHERE id NOT IN/i.test(sql)) {
      const keep = new Set(params);
      for (const id of [...tables.songs.keys()]) if (!keep.has(id)) tables.songs.delete(id);
      return [{ affectedRows: 1 }, []];
    }
    if (/DELETE FROM pulseroom_songs$/i.test(sql.trim())) {
      tables.songs.clear();
      return [{ affectedRows: 1 }, []];
    }
    if (/INSERT INTO pulseroom_jobs/i.test(sql)) {
      tables.jobs.set(params[0], params[4]);
      return [{ affectedRows: 1 }, []];
    }
    if (/DELETE FROM pulseroom_jobs WHERE id NOT IN/i.test(sql)) {
      const keep = new Set(params);
      for (const id of [...tables.jobs.keys()]) if (!keep.has(id)) tables.jobs.delete(id);
      return [{ affectedRows: 1 }, []];
    }
    if (/DELETE FROM pulseroom_jobs$/i.test(sql.trim())) {
      tables.jobs.clear();
      return [{ affectedRows: 1 }, []];
    }
    return [[], []];
  };

  let poolEnded = false;
  const fakePool = {
    query: execQuery,
    async getConnection() {
      return {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        query: execQuery,
      };
    },
    async end() { poolEnded = true; },
  };

  const store = createMySqlStore("mysql://u:p@127.0.0.1:3306/db", { poolFactory: () => fakePool });
  assert.equal(store.kind, "mysql");
  await store.load();
  assert.deepEqual(store.data.songs, []);

  store.data.songs.push({ id: "s1", clientProjectId: "cp1", title: "テスト曲", updatedAt: "2026-01-01T00:00:00Z" });
  store.data.jobs.push({ id: "j1", songId: "s1", status: "succeeded", updatedAt: "2026-01-01T00:00:00Z" });
  await store.persist();

  const reloaded = createMySqlStore("mysql://u:p@127.0.0.1:3306/db", { poolFactory: () => fakePool });
  await reloaded.load();
  assert.equal(reloaded.data.songs.length, 1);
  assert.equal(reloaded.data.songs[0].title, "テスト曲");
  assert.equal(reloaded.data.jobs.length, 1);

  reloaded.data.songs = [];
  reloaded.data.jobs = [];
  await reloaded.persist();
  assert.equal(tables.songs.size, 0);
  assert.equal(tables.jobs.size, 0);

  await store.close();
  assert.equal(poolEnded, true);
});

test("createManusPrivateStorage enforces private/ keys, uploads via presign/put, and materializes after cache eviction", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-remote-storage-"));
  const objects = new Map();
  const calls = [];

  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET" });
    const parsed = new URL(String(url));
    if (parsed.pathname === "/v1/storage/presign/put") {
      assert.equal(init.headers?.authorization, "Bearer test-api-key");
      const key = parsed.searchParams.get("path");
      assert.ok(key.startsWith("private/"));
      return new Response(JSON.stringify({ url: `https://s3.mock/upload/${encodeURIComponent(key)}` }), { status: 200 });
    }
    if (parsed.pathname === "/v1/storage/presign/get") {
      assert.equal(init.headers?.authorization, "Bearer test-api-key");
      const key = parsed.searchParams.get("path");
      const expires = Number(parsed.searchParams.get("expires"));
      assert.ok(expires >= 30 && expires <= 300);
      return new Response(JSON.stringify({ url: `https://s3.mock/download/${encodeURIComponent(key)}` }), { status: 200 });
    }
    if (parsed.hostname === "s3.mock" && parsed.pathname.startsWith("/upload/")) {
      const key = decodeURIComponent(parsed.pathname.slice("/upload/".length));
      const chunks = [];
      for await (const chunk of init.body) chunks.push(Buffer.from(chunk));
      objects.set(key, Buffer.concat(chunks));
      return new Response("", { status: 200 });
    }
    if (parsed.hostname === "s3.mock" && parsed.pathname.startsWith("/download/")) {
      const key = decodeURIComponent(parsed.pathname.slice("/download/".length));
      const bytes = objects.get(key);
      if (!bytes) return new Response("not found", { status: 404 });
      return new Response(bytes, { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  };

  try {
    const storage = createManusPrivateStorage({
      apiUrl: "https://api.manus.mock",
      apiKey: "test-api-key",
      cacheDir: dir,
      fetchImpl: fakeFetch,
    });
    assert.equal(storage.kind, "manus-private");
    const key = storage.keyFor("song-1", "asset-1", "日本語 テスト.wav");
    assert.ok(key.startsWith("private/pulseroom/songs/song-1/asset-1-"));
    assert.ok(/^[\x21-\x7E]+$/.test(key));

    const payload = Buffer.from("RIFF-MOCK-AUDIO-BYTES");
    const stored = await storage.put(key, Readable.from([payload]), 1024, "audio/wav");
    assert.equal(stored.bytes, payload.length);
    assert.deepEqual(objects.get(key), payload);

    // Simulate cold container: wipe local cache, then materialize from remote object storage
    await storage.remove(key);
    const mat = await storage.materialize(key);
    const readBack = await readFile(mat.path);
    assert.deepEqual(readBack, payload);

    const signed = await storage.presignedGetUrl(key, 999);
    assert.ok(signed.startsWith("https://s3.mock/download/"));

    const fallback = createConfiguredStorage({ rootDir: dir, manusApiUrl: "", manusApiKey: "" });
    assert.equal(fallback.kind, "local");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
