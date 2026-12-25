import { describe, expect, test } from "vitest";
import {
  classifyPlayError,
  resolvePlayQuery,
} from "@shepherdjerred/streambot/discord/resolve.ts";
import type { LibraryEntry } from "@shepherdjerred/streambot/sources/library.ts";
import { NoUsableFormatError } from "@shepherdjerred/streambot/sources/format-select.ts";
import { parseFfprobeOutput } from "@shepherdjerred/streambot/sources/probe.ts";
import { assertSportsHasAudioAndVideo } from "@shepherdjerred/streambot/sources/sports-preparation.ts";
import { isHttpUrl } from "@shepherdjerred/streambot/util/http-url.ts";

const entries: LibraryEntry[] = [
  {
    title: "Black Swan",
    path: "/media/movies/Black Swan/Black Swan.mkv",
    relativePath: "Black Swan/Black Swan.mkv",
    library: "movies",
  },
];

describe("isHttpUrl", () => {
  test("recognises http(s) urls only", () => {
    expect(isHttpUrl("https://youtu.be/abc")).toBe(true);
    expect(isHttpUrl("http://example.com")).toBe(true);
    expect(isHttpUrl("ftp://example.com")).toBe(false);
    expect(isHttpUrl("just text")).toBe(false);
  });
});

test("live sports requires a confirmed positive audio channel count", () => {
  const video = {
    codec_type: "video",
    codec_name: "h264",
    width: 1280,
    height: 720,
  };
  const audio = { codec_type: "audio", codec_name: "aac" };
  const missingChannels = parseFfprobeOutput({ streams: [video, audio] });
  const valid = parseFfprobeOutput({
    streams: [video, { ...audio, channels: 2 }],
  });
  expect(() => assertSportsHasAudioAndVideo(missingChannels)).toThrow(
    "did not provide both audio and video",
  );
  expect(() => assertSportsHasAudioAndVideo(valid)).not.toThrow();
});

describe("resolvePlayQuery", () => {
  test("prefers a local library match", () => {
    expect(resolvePlayQuery("black swan", entries)).toEqual({
      kind: "file",
      path: "/media/movies/Black Swan/Black Swan.mkv",
      title: "Black Swan",
    });
  });

  test("treats an http(s) url as a url source", () => {
    expect(resolvePlayQuery("https://youtu.be/abc", entries)).toEqual({
      kind: "url",
      url: "https://youtu.be/abc",
    });
  });

  test("falls back to a search source", () => {
    expect(resolvePlayQuery("never gonna give you up", entries)).toEqual({
      kind: "search",
      query: "never gonna give you up",
    });
  });
});

describe("classifyPlayError", () => {
  test("explains an item with no playable format, per media kind", () => {
    // Matched by class rather than by message text: this is our own failure, not yt-dlp stderr.
    expect(
      classifyPlayError(
        new NoUsableFormatError("music", "selector: bestaudio/best"),
        "url",
      ),
    ).toBe("That item has no audio stream I can play.");
    expect(
      classifyPlayError(
        new NoUsableFormatError("video", "selector: best"),
        "url",
      ),
    ).toContain("mode:music");
  });

  test("recognizes an unsupported site", () => {
    const message = classifyPlayError(
      new Error(
        "yt-dlp exited with code 1: ERROR: Unsupported URL: https://nope.example",
      ),
      "url",
    );
    expect(message).toContain("isn't supported");
  });

  test("recognizes an unavailable/private video", () => {
    expect(
      classifyPlayError(new Error("ERROR: Video unavailable"), "url"),
    ).toContain("unavailable, private, or has been removed");
    expect(
      classifyPlayError(new Error("ERROR: Private video"), "url"),
    ).toContain("unavailable, private, or has been removed");
  });

  test("recognizes a no-results search failure only for search sources", () => {
    expect(
      classifyPlayError(
        new Error("yt-dlp exited with code 1: No videos found"),
        "search",
      ),
    ).toBe("No results found for that search.");
    // Same message on a url source doesn't get the search-specific bucket.
    expect(
      classifyPlayError(
        new Error("yt-dlp exited with code 1: No videos found"),
        "url",
      ).startsWith("Couldn't queue that:"),
    ).toBe(true);
  });

  test("keeps an emoji whole when trimming the generic message", () => {
    const message = classifyPlayError(
      new Error(`${"x".repeat(199)}😀${"y".repeat(50)}`),
      "url",
    );
    expect(message).toBe(`Couldn't queue that: ${"x".repeat(199)}…`);
    expect(message.isWellFormed()).toBe(true);
  });

  test("falls back to a trimmed generic message for anything else", () => {
    const longMessage = `yt-dlp exited with code 1: ${"x".repeat(500)}`;
    const message = classifyPlayError(new Error(longMessage), "url");
    expect(message.startsWith("Couldn't queue that:")).toBe(true);
    expect(message.length).toBeLessThan(longMessage.length);
  });
});
