import { describe, expect, test } from "vitest";
import {
  MAX_DISCORD_ALERT_AGE_MS,
  postmatchReportFreshnessDeadline,
} from "#src/league/tasks/postmatch/match-report-delivery.ts";

const GAME_CREATION = Date.parse("2026-09-12T09:00:00.000Z");

describe("post-match report freshness", () => {
  test("the deadline is the match's own age limit, not the pass's", () => {
    // Keyed to gameCreation rather than to when this pass happens to run, so
    // every pass over one match agrees on the same instant.
    expect(postmatchReportFreshnessDeadline(GAME_CREATION).getTime()).toBe(
      GAME_CREATION + MAX_DISCORD_ALERT_AGE_MS,
    );
  });
});
