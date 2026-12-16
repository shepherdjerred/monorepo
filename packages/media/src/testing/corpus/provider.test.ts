import { expect, test } from "vitest";
import { fixture, observed } from "./provider.test-fixture.ts";
import { replayCorpusCandidate } from "./replay.ts";

test("the same provider gates handle stale and insufficient seeds, delay and rejected observations", async () => {
  const { baseline, web } = await fixture();
  const stale = { ...observed(35), evaluatedAt: "2026-07-01T12:30:01.000Z" };
  const delayed = observed(3);
  delayed.policy.delaySeconds = 30;
  for (const [observation, reason] of [
    [stale, "minimum_seeders_not_met"],
    [observed(0), "minimum_seeders_not_met"],
    [{ ...observed(5), rejected: true }, "release_previously_rejected"],
    [{ ...observed(5), enabled: false }, "provider_disabled"],
    [delayed, "release_delay_pending"],
  ] as const) {
    const result = await replayCorpusCandidate(
      baseline.input,
      { ...web, observation },
      baseline.profile,
    );
    expect(result.accepted).toBe(false);
    expect(result.reasons).toContain(reason);
  }
});
