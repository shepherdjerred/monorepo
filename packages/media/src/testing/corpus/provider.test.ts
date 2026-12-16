import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guide from "#domain/quality-guide/guide-fixture.json";
import { loadCorpus } from "./load.ts";
import { replayCorpusCandidate, corpusProfile } from "./replay.ts";
import { reportCorpusCase } from "./report.ts";
import { replayRetained } from "./retained.ts";

const instant = "2026-07-01T12:00:00.000Z";
function observed(seeders: number) {
  return {
    firstSeenAt: instant,
    evaluatedAt: instant,
    observedAt: instant,
    seeders,
    enabled: true,
    rejected: false,
    policy: {
      priority: 20,
      minimumSeeders: 1,
      delaySeconds: 0,
      bypassAtHighestQuality: false,
    },
  };
}

async function fixture() {
  const loaded = await loadCorpus(
    fileURLToPath(new URL("seeds/manifest.json", import.meta.url)),
  );
  const entry = loaded.manifest.cases[0];
  if (entry === undefined) throw new Error("Authored baseline missing");
  const baseline = await loaded.readCase(entry);
  const [web, remux] = baseline.input.candidates;
  if (web === undefined || remux === undefined)
    throw new Error("Movie listings missing");
  return { baseline, web, remux };
}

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

test("current household policy replays the packaged evidence matcher and favors viable sources", async () => {
  const { baseline, web, remux } = await fixture();
  web.title += "-MEDIA";
  remux.title += "-MEDIA";
  web.observation = observed(10);
  remux.observation = observed(1);
  baseline.input.candidates = [web, remux];
  const { rules } = compileQualityGuide("movie", {
    revision: guide.revision,
    committedAt: guide.committedAt,
    ...guide.sources.movie,
  });
  if (rules.resolved === undefined) throw new Error("Missing compiled guide");
  const profile = { id: "test", version: 1, rules };
  baseline.profile = corpusProfile(
    {
      kind: "managed_rules",
      artifact: baseline.entry.profile.artifact,
      provenance: {
        ...baseline.entry.profile.provenance,
        sourceVersion: rules.resolved.sourceVersion,
      },
    },
    profile,
  );
  const report = await reportCorpusCase(baseline, "RegexOracle");
  expect(report.ranking).toEqual(["web", "remux"]);
  const comparison = await replayRetained(
    { profile, inputs: [baseline.input] },
    "RegexOracle",
  );
  expect(comparison).toMatchObject({
    targets: 1,
    considered: 2,
    eligible: 2,
    multipleEligibleListings: 1,
  });
  expect(JSON.stringify(comparison)).not.toContain(web.title);
  expect(JSON.stringify(comparison)).not.toContain(web.providerId);
  remux.observation = observed(20);
  const healthy = await reportCorpusCase(baseline, "RegexOracle");
  expect(healthy.ranking).toEqual(["remux", "web"]);
});
