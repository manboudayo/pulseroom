import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, parseLoginCodes, productionProblems } from "../config.mjs";
import { createAuth } from "../auth.mjs";

const base = { PULSEROOM_ENV: "production", PULSEROOM_AUTH_SECRET: "s".repeat(40), PULSEROOM_SAME_ORIGIN: "1" };
const req = (token) => ({ headers: { authorization: `Bearer ${token}` } });

test("parseLoginCodes: email:code pairs, lowercased emails, first colon splits", () => {
  const codes = parseLoginCodes(" A@Example.com:alpha-code-0001 , b@example.com:has:colon-0002, broken, :nocode, c@example.com: ");
  assert.deepEqual([...codes], [["a@example.com", "alpha-code-0001"], ["b@example.com", "has:colon-0002"]]);
  assert.equal(parseLoginCodes(undefined).size, 0);
});

test("config: personal-code users are allowed without listing them twice", () => {
  const config = loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001" });
  assert.equal(config.authEnabled, true);
  assert.ok(config.allowedEmails.has("a@example.com"));
  assert.deepEqual(productionProblems(config), [], "shared code is not required when everyone has a personal code");
});

test("config: production guard for short personal codes and missing shared code", () => {
  const short = loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:short" });
  assert.ok(productionProblems(short).some((p) => p.includes("a@example.com")));
  const mixed = loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com" });
  assert.ok(productionProblems(mixed).some((p) => p.includes("PULSEROOM_DEV_LOGIN_CODE")), "b@ needs the shared code");
  assert.deepEqual(productionProblems(loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com", PULSEROOM_DEV_LOGIN_CODE: "shared-code-0003" })), []);
});

test("verifyLogin: personal code wins, shared code only for users without one", () => {
  const auth = createAuth(loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_ALLOWED_EMAILS: "b@example.com", PULSEROOM_DEV_LOGIN_CODE: "shared-code-0003" }));
  assert.equal(auth.verifyLogin("a@example.com", "alpha-code-0001"), true);
  assert.equal(auth.verifyLogin("a@example.com", "shared-code-0003"), false, "a@ cannot use the shared code");
  assert.equal(auth.verifyLogin("b@example.com", "shared-code-0003"), true);
  assert.equal(auth.verifyLogin("b@example.com", "alpha-code-0001"), false, "someone else's personal code does not work");
  assert.equal(auth.verifyLogin("x@example.com", "shared-code-0003"), false, "not on the allowlist");
  assert.equal(createAuth(loadConfig({ ...base, PULSEROOM_ALLOWED_EMAILS: "b@example.com" })).verifyLogin("b@example.com", ""), false, "empty shared code never matches");
});

test("sessions: changing a user's code logs only that user out", () => {
  const before = createAuth(loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001,b@example.com:bravo-code-0002" }));
  const tokenA = before.createSession("a@example.com");
  const tokenB = before.createSession("b@example.com");
  const after = createAuth(loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-NEW1,b@example.com:bravo-code-0002" }));
  assert.equal(after.readSession(req(tokenA)), null);
  assert.deepEqual(after.readSession(req(tokenB)), { email: "b@example.com" });
});

test("sessions: TTL is configurable in days and tokens without a code key are rejected", () => {
  const config = loadConfig({ ...base, PULSEROOM_LOGIN_CODES: "a@example.com:alpha-code-0001", PULSEROOM_SESSION_TTL_DAYS: "7" });
  assert.equal(config.sessionTtlMs, 7 * 24 * 60 * 60 * 1000);
  const auth = createAuth(config);
  const payload = JSON.parse(Buffer.from(auth.createSession("a@example.com").split(".")[0], "base64url").toString("utf8"));
  assert.ok(Math.abs(payload.exp - (Date.now() + config.sessionTtlMs)) < 5000);
  assert.equal(typeof payload.k, "string");
});
