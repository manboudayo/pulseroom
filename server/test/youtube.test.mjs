import test from "node:test";
import assert from "node:assert/strict";
import { validateYouTubeUrl } from "../youtube.mjs";

test("YouTube URL validation accepts canonical single videos", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "https://www.youtube.com/live/dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
  ]) {
    const result = validateYouTubeUrl(url);
    assert.equal(result.error, undefined);
    assert.equal(result.url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  }
});

test("YouTube URL validation rejects playlists, malformed IDs and non-YouTube hosts", () => {
  for (const url of [
    "https://www.youtube.com/watch",
    "https://www.youtube.com/watch?list=PL1234567890",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890",
    "https://www.youtube.com/playlist?list=PL1234567890",
    "https://youtu.be/not-a-video-id",
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://example.com/watch?v=dQw4w9WgXcQ",
  ]) {
    assert.ok(validateYouTubeUrl(url).error, url);
  }
});
