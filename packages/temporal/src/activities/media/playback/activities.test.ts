import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test, vi } from "vitest";
import { createPlaybackWorkerActivities } from "./activities.ts";

afterEach(() => vi.restoreAllMocks());

test.each([
  { rejections: [], logged: 0 },
  {
    rejections: [
      "viewer_or_player_changed",
      "duplicate",
      "viewer_or_player_changed",
    ],
    logged: 1,
  },
])(
  "logs rejected playback sessions by count and reason only",
  async (entry) => {
    const lines: string[] = [];
    for (const method of ["log", "warn", "error"] as const)
      vi.spyOn(console, method).mockImplementation((line: unknown) => {
        lines.push(String(line));
      });
    const observed = {
      observed: 4,
      completed: 0,
      rejections: entry.rejections,
    };
    const activities = createPlaybackWorkerActivities(() =>
      Promise.resolve({
        playback: { reconcile: () => Promise.resolve(observed) },
        requestInterests: {
          reconcile: () => Promise.resolve({ nextCursor: null, processed: 0 }),
        },
      }),
    );
    await expect(
      new MockActivityEnvironment().run(activities.reconcileMediaPlayback),
    ).resolves.toEqual(observed);
    const rejected = lines.filter((line) =>
      line.includes("Plex playback sessions rejected"),
    );
    expect(rejected).toHaveLength(entry.logged);
    for (const line of rejected)
      expect(JSON.parse(line)).toMatchObject({
        rejected: 3,
        reasons: ["duplicate", "viewer_or_player_changed"],
      });
  },
);
