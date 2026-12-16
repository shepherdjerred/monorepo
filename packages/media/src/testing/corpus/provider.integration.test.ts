import { expect, test } from "vitest";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guide from "#domain/quality-guide/guide-fixture.json";
import { fixture, observed } from "./provider.test-fixture.ts";
import { corpusProfile } from "./replay.ts";
import { reportCorpusCase } from "./report.ts";
import { replayRetained } from "./retained.ts";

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
