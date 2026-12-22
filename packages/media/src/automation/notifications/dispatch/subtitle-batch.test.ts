import { describe, expect, test } from "vitest";
import {
  effectivePreference,
  isKindEnabledForPreference,
} from "./preferences.ts";
import {
  formatSeasonEpisodeCode,
  formatSubtitleBatchMessage,
  mergeBatchEpisodes,
} from "./subtitle-batch-format.ts";

describe("subtitle season batch formatting", () => {
  test("formats a single episode cleanly with SxxExx code", () => {
    expect(formatSeasonEpisodeCode(1, 1)).toBe("S01E01");
    expect(formatSeasonEpisodeCode(2, 12)).toBe("S02E12");
    expect(formatSeasonEpisodeCode(3, null)).toBe("Season 3");

    const single = formatSubtitleBatchMessage({
      seriesId: "series-bear",
      seriesTitle: "The Bear",
      seasonNumber: 1,
      episodes: [{ mediaId: "ep-1", episodeNumber: 1, title: "System" }],
    });
    expect(single).toEqual({
      title: "The Bear S01E01 has requested subtitles ready",
      body: null,
      href: "/media/ep-1",
    });
  });

  test("formats 8 episodes in the same season as one batched summary", () => {
    const episodes = Array.from({ length: 8 }, (_, index) => ({
      mediaId: `ep-${String(8 - index)}`,
      episodeNumber: 8 - index,
      title: `Episode ${String(8 - index)}`,
    }));
    const batched = formatSubtitleBatchMessage({
      seriesId: "series-bear",
      seriesTitle: "The Bear",
      seasonNumber: 1,
      episodes: mergeBatchEpisodes([], episodes),
    });
    expect(batched).toEqual({
      title: "The Bear Season 1 has requested subtitles ready (8 episodes)",
      body: "Episodes: E01, E02, E03, E04, E05, E06, E07, E08",
      href: "/media/series-bear",
    });
  });

  test("truncates episode lists longer than 12 episodes cleanly", () => {
    const episodes = Array.from({ length: 15 }, (_, index) => ({
      mediaId: `ep-${String(index + 1)}`,
      episodeNumber: index + 1,
      title: `Episode ${String(index + 1)}`,
    }));
    const batched = formatSubtitleBatchMessage({
      seriesId: "series-long",
      seriesTitle: "Andor",
      seasonNumber: 2,
      episodes,
    });
    expect(batched.title).toBe(
      "Andor Season 2 has requested subtitles ready (15 episodes)",
    );
    expect(batched.body).toBe(
      "Episodes: E01, E02, E03, E04, E05, E06, E07, E08, E09, E10, E11, E12, and 3 more",
    );
  });
});

describe("effective notification preferences", () => {
  test("applies sensible defaults when no preference row exists", () => {
    const defaults = effectivePreference(null);
    expect(defaults).toEqual({
      inAppEnabled: true,
      emailEnabled: false,
      discordEnabled: false,
      upgrades: false,
      removalCompleted: false,
      subtitlesReady: true,
      issues: true,
      requestStalled: true,
      newRequests: false,
    });
    expect(isKindEnabledForPreference("media_available", defaults)).toBe(true);
    expect(isKindEnabledForPreference("subtitles_ready", defaults)).toBe(true);
    expect(isKindEnabledForPreference("issue_reported", defaults)).toBe(true);
    expect(isKindEnabledForPreference("issue_updated", defaults)).toBe(true);
    expect(isKindEnabledForPreference("issue_resolved", defaults)).toBe(true);
    expect(isKindEnabledForPreference("request_stalled", defaults)).toBe(true);
    expect(isKindEnabledForPreference("new_request", defaults)).toBe(false);
    expect(isKindEnabledForPreference("media_upgraded", defaults)).toBe(false);
    expect(isKindEnabledForPreference("files_quarantined", defaults)).toBe(
      false,
    );
  });

  test("respects explicit opt-in and opt-out toggles", () => {
    const custom = effectivePreference({
      inAppEnabled: false,
      subtitlesReady: false,
      issues: false,
      requestStalled: false,
      newRequests: true,
      upgrades: true,
      removalCompleted: true,
    });
    expect(isKindEnabledForPreference("subtitles_ready", custom)).toBe(false);
    expect(isKindEnabledForPreference("issue_reported", custom)).toBe(false);
    expect(isKindEnabledForPreference("request_stalled", custom)).toBe(false);
    expect(isKindEnabledForPreference("new_request", custom)).toBe(true);
    expect(isKindEnabledForPreference("media_upgraded", custom)).toBe(true);
    expect(isKindEnabledForPreference("files_purged", custom)).toBe(true);
  });
});
