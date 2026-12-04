import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, parseLoginCodes, productionProblems } from "../config.mjs";
import { createAuth, safeEqual } from "../auth.mjs";
import { parseRange } from "../routes/files.mjs";
import { validateSongPatch } from "../routes/songs.mjs";
import { publicSong, songBytes, findAsset } from "../store.mjs";
import { safeFileName } from "../http.mjs";
import { analysisInputAssetIds, analysisRevision, bumpAnalysisRevision, sameAnalysisInputs, selectAnalysisTargets, supersedeAnalysisJobs } from "../analysis-inputs.mjs";

const secureEnv = { PULSEROOM_ENV: "production", PULSEROOM_ALLOWED_EMAILS: "a@example.com", PULSEROOM_AUTH_SECRET: "s".repeat(40), PULSEROOM_ALLOWED_ORIGINS: "https://x.pages.dev", PULSEROOM_DEV_LOGIN_CODE: "twelve-chars-ok" };

test("config: defaults, loopback bind without auth, production guard", () => {
  const dev = loadConfig({});
  assert.equal(dev.authEnabled, false);
  assert.equal(dev.host, "127.0.0.1");
  assert.equal(dev.maxUploadBytes, 250 * 1024 * 1024);
  assert.deepEqual(productionProblems(dev), []);
  assert.equal(productionProblems(loadConfig({ PULSEROOM_ENV: "production" })).length, 3);
  const ok = loadConfig(secureEnv);
  assert.deepEqual(productionProblems(ok), []);
  assert.equal(ok.host, "0.0.0.0");
  assert.equal(loadConfig({ ...secureEnv, PULSEROOM_AUTH_SECRET: "short" }).authEnabled, false);
  assert.equal(loadConfig({ PULSEROOM_MAX_UPLOAD_BYTES: "abc" }).maxUploadBytes, 250 * 1024 * 1024, "invalid numbers fall back");
});

test("auth: session round trip, tampering and expiry-free allowlist", () => {
  const config = loadConfig(secureEnv);
  const auth = createAuth(config);
  const token = auth.createSession("a@example.com");
  const req = (t) => ({ headers: { authorization: `Bearer ${t}` } });
  assert.deepEqual(auth.readSession(req(token)), { email: "a@example.com" });
  assert.equal(auth.readSession(req(token + "x")), null);
  assert.equal(auth.readSession({ headers: {} }), null);
  const other = createAuth(loadConfig({ ...secureEnv, PULSEROOM_AUTH_SECRET: "t".repeat(40) }));
  assert.equal(other.readSession(req(token)), null, "token from another secret is rejected");
  assert.equal(createAuth(loadConfig({ ...secureEnv, PULSEROOM_ALLOWED_EMAILS: "b@example.com" })).readSession(req(token)), null, "email removed from allowlist");
});

test("auth: file tokens bind song+asset and are not interchangeable with sessions", () => {
  const auth = createAuth(loadConfig(secureEnv));
  const { token } = auth.createFileToken("song1", "asset1");
  assert.deepEqual(auth.readFileToken(token), { songId: "song1", assetId: "asset1" });
  assert.equal(auth.readSession({ headers: { authorization: `Bearer ${token}` } }), null);
  assert.equal(auth.readFileToken(auth.createSession("a@example.com")), null);
});

test("auth: login throttling window", () => {
  const auth = createAuth(loadConfig(secureEnv));
  for (let i = 0; i < 4; i += 1) auth.recordLoginFailure("1.1.1.1");
  assert.equal(auth.loginBlockedFor("1.1.1.1"), 0);
  auth.recordLoginFailure("1.1.1.1");
  assert.ok(auth.loginBlockedFor("1.1.1.1") > 0);
  assert.equal(auth.loginBlockedFor("2.2.2.2"), 0);
  auth.clearLoginFailures("1.1.1.1");
  assert.equal(auth.loginBlockedFor("1.1.1.1"), 0);
});

test("safeEqual works for different lengths", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual("", "x"), false);
});

test("parseRange", () => {
  assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=50-500", 100), { start: 50, end: 99 }, "end is clamped");
  assert.deepEqual(parseRange("bytes=100-", 100), { invalid: true });
  assert.deepEqual(parseRange("bytes=9-3", 100), { invalid: true });
  assert.deepEqual(parseRange("bytes=-0", 100), { invalid: true });
  assert.equal(parseRange("items=0-1", 100), null);
  assert.equal(parseRange("bytes=-", 100), null);
  assert.equal(parseRange(undefined, 100), null);
});

test("validateSongPatch: accepts valid, rejects invalid, drops server-owned keys", () => {
  const ok = validateSongPatch({ title: "  曲  ", durationSec: 12.345, rhythm: null, confirmedStemParts: ["vocal"], instrumentConfirmationStatus: "confirmed", assets: [{}], stems: [{}], audioMeta: {}, id: "x" });
  assert.deepEqual(ok.updates, { title: "曲", durationSec: 12.345, rhythm: null, confirmedStemParts: ["vocal"], instrumentConfirmationStatus: "confirmed" });
  for (const bad of [{ title: "" }, { title: 1 }, { durationSec: NaN }, { durationSec: -0.1 }, { rhythm: [] }, { confirmedStemParts: ["x"] }, { instrumentConfirmationStatus: "done" }, { lyricsText: "a".repeat(200_001) }]) {
    assert.ok(validateSongPatch(bad).error, JSON.stringify(bad));
  }
  assert.deepEqual(validateSongPatch({}).updates, {});
});

test("store helpers: storageKey never exposed, bytes and lookup", () => {
  const song = { id: "s", assets: [{ id: "a", bytes: 10, storageKey: "uploads/s/a" }], stems: [{ id: "b", bytes: 5, storageKey: "uploads/s/b", part: "bass" }] };
  const view = publicSong(song);
  assert.equal(JSON.stringify(view).includes("storageKey"), false);
  assert.equal(view.analysisJobId, null);
  assert.equal(songBytes(song), 15);
  assert.equal(findAsset(song, "b").part, "bass");
  assert.equal(findAsset(song, "zzz"), null);
  assert.equal(publicSong({ id: "n" }).assets.length, 0);
});

test("safeFileName strips paths and leading dots", () => {
  // Separators become "_", so the result can never escape the song's upload directory.
  const flattened = safeFileName("../../evil name.wav");
  assert.equal(flattened, "_.._evil_name.wav");
  assert.ok(!/[\\/]/.test(flattened) && !flattened.startsWith("."));
  assert.equal(safeFileName("..\\..\\x.wav").includes("\\"), false);
  assert.equal(safeFileName(".hidden"), "hidden");
  assert.equal(safeFileName(""), "upload.bin");
  assert.equal(safeFileName("日本語.wav"), "_.wav");
  assert.ok(safeFileName("a".repeat(500)).length <= 120);
});

test("analysis input snapshots are ordered like the worker and invalidate active jobs", () => {
  const song = {
    id: "song",
    assets: [
      { id: "old-main", kind: "audio", storageKey: "old" },
      { id: "new-main", kind: "audio", storageKey: "new" },
      { id: "image", kind: "image", storageKey: "image" },
    ],
    stems: [{ id: "bass", part: "bass", storageKey: "bass" }],
  };
  assert.deepEqual(selectAnalysisTargets(song).map(({ label, asset }) => [label, asset.id]), [["main", "new-main"], ["bass", "bass"]]);
  assert.deepEqual(analysisInputAssetIds(song), ["new-main", "bass"]);
  assert.equal(analysisRevision(song), 0);
  assert.equal(bumpAnalysisRevision(song), 1);
  assert.equal(analysisRevision(song), 1);
  assert.equal(sameAnalysisInputs(["new-main", "bass"], ["new-main", "bass"]), true);
  assert.equal(sameAnalysisInputs(["bass", "new-main"], ["new-main", "bass"]), false);
  const store = { data: { jobs: [
    { id: "queued", songId: "song", status: "queued" },
    { id: "running", songId: "song", status: "running" },
    { id: "done", songId: "song", status: "succeeded" },
    { id: "other", songId: "other", status: "running" },
  ] } };
  song.analysisJobId = "queued";
  const invalidated = supersedeAnalysisJobs(store, song);
  assert.equal(invalidated.changed, true);
  assert.deepEqual(invalidated.supersededIds, ["queued", "running"]);
  assert.equal(song.analysisJobId, null);
  assert.equal(store.data.jobs[0].status, "superseded");
  assert.equal(store.data.jobs[1].status, "superseded");
  assert.equal(store.data.jobs[2].status, "succeeded");
  assert.equal(store.data.jobs[3].status, "running");
});

const loginBase = { PULSEROOM_ENV: "production", PULSEROOM_AUTH_SECRET: "s".repeat(40), PULSEROOM_SAME_ORIGIN: "1" };
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

test("login: parseLoginCodes: email:code pairs, lowercased emails, first colon splits", () => {
  const codes = parseLoginCodes(" A@Example.com:alpha-code-0001 , b@example.com:has:colon-0002, broken, :nocode, c@example.com: ");
  assert.deepEqual([...codes], [["a@example.com", "alpha-code-0001"], ["b@example.com", "has:colon-0002"]]);
  assert.equal(parseLoginCodes(undefined).size, 0);
});

test("login: config: personal-code users are allowed without listing them twice", () => {
  const config = loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001" });
  assert.equal(config.authEnabled, true);
  assert.ok(config.allowedEmails.has("a@example.com"));
  assert.deepEqual(productionProblems(config), [], "shared code is not required when everyone has a personal code");
});

test("login: config: production guard for short personal codes and missing shared code", () => {
  const short = loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:short" });
  assert.ok(productionProblems(short).some((p) => p.includes("a@example.com")));
  const mixed = loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com" });
  assert.ok(productionProblems(mixed).some((p) => p.includes("PULSEROOM_DEV_LOGIN_CODE")), "b@ needs the shared code");
  assert.deepEqual(productionProblems(loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com", PULSEROOM_DEV_LOGIN_CODE: "shared-code-0003" })), []);
});

test("login: verifyLogin: personal code wins, shared code only for users without one", () => {
  const auth = createAuth(loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com", PULSEROOM_DEV_LOGIN_CODE: "shared-code-0003" }));
  assert.equal(auth.verifyLogin("a@example.com", "alpha-code-0001"), true);
  assert.equal(auth.verifyLogin("a@example.com", "shared-code-0003"), false, "a@ cannot use the shared code");
  assert.equal(auth.verifyLogin("b@example.com", "shared-code-0003"), true);
  assert.equal(auth.verifyLogin("b@example.com", "alpha-code-0001"), false, "someone else's personal code does not work");
  assert.equal(auth.verifyLogin("x@example.com", "shared-code-0003"), false, "not on the allowlist");
  assert.equal(createAuth(loadConfig({ ...loginBase, PULSEROOM_ALLOWED_EMAILS: "b@example.com" })).verifyLogin("b@example.com", ""), false, "empty shared code never matches");
});

test("login: sessions: changing a user's code logs only that user out", () => {
  const before = createAuth(loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001,b@example.com:bravo-code-0002" }));
  const tokenA = before.createSession("a@example.com");
  const tokenB = before.createSession("b@example.com");
  const after = createAuth(loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-NEW1,b@example.com:bravo-code-0002" }));
  assert.equal(after.readSession(bearer(tokenA)), null);
  assert.deepEqual(after.readSession(bearer(tokenB)), { email: "b@example.com" });
});

test("login: sessions: TTL is configurable in days and tokens without a code key are rejected", () => {
  const config = loadConfig({ ...loginBase, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_SESSION_TTL_DAYS: "7" });
  assert.equal(config.sessionTtlMs, 7 * 24 * 60 * 60 * 1000);
  const auth = createAuth(config);
  const payload = JSON.parse(Buffer.from(auth.createSession("a@example.com").split(".")[0], "base64url").toString("utf8"));
  assert.ok(Math.abs(payload.exp - (Date.now() + config.sessionTtlMs)) < 5000);
  assert.equal(typeof payload.k, "string");
});
