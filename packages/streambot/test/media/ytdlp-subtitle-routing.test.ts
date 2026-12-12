import { beforeEach, describe, expect, test, vi } from "vitest";
import { loadConfig } from "@shepherdjerred/streambot/config/index.ts";
import { resolveWithYtdlp } from "@shepherdjerred/streambot/sources/ytdlp.ts";

const mocks = vi.hoisted(() => ({
  runSubprocess: vi.fn(),
  resolveSubtitleForYtdlp: vi.fn(),
}));

vi.mock("@shepherdjerred/streambot/sources/subprocess.ts", () => ({
  runSubprocess: mocks.runSubprocess,
}));
vi.mock("@shepherdjerred/streambot/sources/subtitle-io.ts", () => ({
  resolveSubtitleForYtdlp: mocks.resolveSubtitleForYtdlp,
}));

const config = loadConfig({
  BOT_TOKEN: "bot",
  USER_TOKENS: "user",
  VIDEOS_DIR: ".",
});
const signal = new AbortController().signal;

describe("yt-dlp subtitle routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveSubtitleForYtdlp.mockResolvedValue(undefined);
  });

  test.each([
    { mode: "music" as const, live: false, expected: false },
    { mode: "video" as const, live: true, expected: false },
    { mode: "video" as const, live: false, expected: true },
  ])(
    "resolves subtitles for $mode live=$live: $expected",
    async ({ mode, live, expected }) => {
      mocks.runSubprocess.mockResolvedValue({
        stdout: JSON.stringify({
          title: "Example",
          url: "https://example.com/",
          webpage_url: "https://example.com/",
          is_live: live,
        }),
        stderr: "",
        exitCode: 0,
      });
      const result = await resolveWithYtdlp(
        config,
        { kind: "url", url: "https://example.com/", mode },
        signal,
      );
      expect(result.mediaKind).toBe(mode);
      expect(mocks.runSubprocess).toHaveBeenCalledTimes(1);
      expect(mocks.resolveSubtitleForYtdlp).toHaveBeenCalledTimes(
        expected ? 1 : 0,
      );
    },
  );
});
