import { describe, expect, test } from "vitest";
import {
  getStreamerMode,
  scrambleChatTitle,
  setStreamerMode,
  toggleStreamerMode,
} from "#src/sync/streamer-mode.ts";

describe("streamer-mode", () => {
  test("scrambles session titles deterministically without leaking input", () => {
    const first = scrambleChatTitle("topic-a1b2c3d4");
    const repeat = scrambleChatTitle("topic-a1b2c3d4");
    const other = scrambleChatTitle("topic-99887766");
    expect(first).toBe(repeat);
    expect(first.length).toBeGreaterThan(5);
    expect(first).not.toContain("topic-a1b2c3d4");
    expect(other).not.toBe(first);
  });

  test("toggles state cleanly", () => {
    setStreamerMode(false);
    expect(getStreamerMode()).toBe(false);
    expect(toggleStreamerMode()).toBe(true);
    expect(getStreamerMode()).toBe(true);
    setStreamerMode(false);
    expect(getStreamerMode()).toBe(false);
  });
});
