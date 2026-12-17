import { afterEach, describe, expect, test, vi } from "vitest";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import { discordArchiveToken } from "./discord-archive-io.ts";
import {
  assertDiscordPageOrder,
  nextTraversalCursor,
} from "./discord-archive-page-order.ts";

describe("Discord archive page ordering", () => {
  test("accepts Discord's newest-to-oldest order for every cursor direction", () => {
    expect(() =>
      assertDiscordPageOrder({
        messageIds: ["3", "2", "1"],
        direction: "backward",
        objectKey: "backward.json",
      }),
    ).not.toThrow();
    expect(() =>
      assertDiscordPageOrder({
        messageIds: ["3", "2", "1"],
        direction: "forward",
        objectKey: "forward.json",
      }),
    ).not.toThrow();
    expect(() =>
      assertDiscordPageOrder({
        messageIds: ["3", "2", "1"],
        direction: "daily-overlap",
        objectKey: "overlap.json",
      }),
    ).not.toThrow();
  });

  test("rejects reversed and duplicate IDs", () => {
    expect(() =>
      assertDiscordPageOrder({
        messageIds: ["2", "3"],
        direction: "forward",
        objectKey: "reversed.json",
      }),
    ).toThrow("newest-to-oldest");
    expect(() =>
      assertDiscordPageOrder({
        messageIds: ["2", "2"],
        direction: "backward",
        objectKey: "duplicate.json",
      }),
    ).toThrow("newest-to-oldest");
  });

  test("advances multi-page traversal cursors from the correct page boundary", () => {
    expect(
      nextTraversalCursor({
        direction: "forward",
        messageIds: ["100", "90", "80"],
        previousCursor: "79",
      }),
    ).toBe("100");
    expect(
      nextTraversalCursor({
        direction: "forward",
        messageIds: ["120", "110", "101"],
        previousCursor: "100",
      }),
    ).toBe("120");
    expect(
      nextTraversalCursor({
        direction: "backward",
        messageIds: ["100", "90", "80"],
        previousCursor: undefined,
      }),
    ).toBe("80");
    expect(
      nextTraversalCursor({
        direction: "forward",
        messageIds: [],
        previousCursor: "120",
      }),
    ).toBe("120");
  });
});

describe("Discord archive credentials", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("reads the token from the environment variable the profile names", () => {
    const profile = glitterGuildProfile();
    vi.stubEnv(profile.tokenEnv, "test-token");
    expect(discordArchiveToken(profile)).toBe("test-token");
  });

  test("fails loudly when the profile's token variable is missing or blank", () => {
    const profile = glitterGuildProfile();
    vi.stubEnv(profile.tokenEnv, undefined);
    expect(() => discordArchiveToken(profile)).toThrow(
      "GLITTER_DISCORD_TOKEN is required",
    );
    vi.stubEnv(profile.tokenEnv, "");
    expect(() => discordArchiveToken(profile)).toThrow(
      "GLITTER_DISCORD_TOKEN is required",
    );
  });
});
