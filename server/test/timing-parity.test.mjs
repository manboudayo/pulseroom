// The browser copy (src/lib/timing-windows.ts) and the server copy (server/beat-timing.mjs)
// of the strict window judgement must agree to the microsecond.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as server from "../beat-timing.mjs";
import * as client from "../../src/lib/timing-windows.ts";
import { buildBeatGrid } from "../rhythm-analysis.mjs";

test("thresholds are identical", () => {
  assert.equal(client.TIMING_PASS_P95_MS, server.TIMING_PASS_P95_MS);
  assert.equal(client.TIMING_PASS_MAX_MS, server.TIMING_PASS_MAX_MS);
  assert.equal(client.MATCH_FRACTION, server.MATCH_FRACTION);
});

test("windows are identical on jittered, shifted and sparse onsets", () => {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const [bpm, duration] of [[120, 37.3], [93.7, 61], [174.25, 25]]) {
    const beats = buildBeatGrid({ bpm, offsetSec: 0.123, durationSec: duration });
    const onsets = beats
      .filter(() => rnd() > -0.6)
      .map((b) => b.timeSec + 0.008 * (b.timeSec > duration / 2 ? 1 : 0) + rnd() * 0.004);
    for (let i = 0; i < 30; i += 1) onsets.push(Math.abs(rnd()) * duration);
    const fromServer = server.validateTimingWindows(beats, onsets.map((timeSec) => ({ timeSec })), duration, 60 / bpm, 10);
    const fromClient = client.validateTimingWindows(beats, onsets, duration, 60 / bpm, 10);
    assert.deepEqual(fromClient, fromServer);
  }
});
