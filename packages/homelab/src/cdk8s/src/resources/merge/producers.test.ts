import { App, Chart } from "cdk8s";
import { expect, test } from "vitest";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import {
  ciProducerResources,
  mergeCiIngress,
  temporalProducerEnv,
} from "./producers.ts";

function chart(name: string) {
  return new Chart(new App(), name, {
    namespace: name,
    disableResourceNameHashes: true,
  });
}

test("prepared producers have no submission grants", () => {
  const scope = chart("test");
  const release = { stage: "prepared" } as const;
  ciProducerResources(scope, "woodpecker-ci", release);
  expect(temporalProducerEnv(scope, "repo-worker", release)).toEqual({});
  expect(temporalProducerEnv(scope, "scout-worker", release)).toEqual({});
  expect(temporalProducerEnv(scope, "glitter-context-worker", release)).toEqual(
    {},
  );
  expect(scope.toJson()).toEqual([]);
  expect(mergeCiIngress(release)).toEqual([]);
});

test("a producer without a vault item gets no credential", () => {
  const scope = chart("temporal");
  const release = fixtureMergeRelease("provisioned");
  release.producerItems.renovate = null;
  expect(
    Object.keys(temporalProducerEnv(scope, "repo-worker", release)),
  ).toEqual(["MERGE_LINK_ROT_TOKEN"]);
  expect(JSON.stringify(scope.toJson())).not.toContain("merge-submit-renovate");
});

test("provisioned submitters receive only their own credentials", () => {
  const scope = chart("temporal");
  const release = fixtureMergeRelease("provisioned");
  expect(
    Object.keys(temporalProducerEnv(scope, "repo-worker", release)),
  ).toEqual(["MERGE_LINK_ROT_TOKEN", "MERGE_RENOVATE_TOKEN"]);
  expect(
    Object.keys(temporalProducerEnv(scope, "scout-worker", release)).sort(),
  ).toEqual([
    "MERGE_DATA_DRAGON_TOKEN",
    "MERGE_SCOUT_CHAMPION_META_TOKEN",
    "MERGE_SCOUT_LANE_PRIORS_TOKEN",
    "MERGE_SCOUT_QUEUE_WINDOWS_TOKEN",
    "MERGE_SCOUT_TIPS_TOKEN",
  ]);
  expect(
    Object.keys(temporalProducerEnv(scope, "glitter-context-worker", release)),
  ).toEqual(["MERGE_GLITTER_CONTEXT_TOKEN"]);
  const ci = chart("woodpecker");
  ciProducerResources(ci, "woodpecker-ci", release);
  const rendered = ci.toJson();
  const items = rendered.filter(
    (resource) => resource.kind === "OnePasswordItem",
  );
  expect(items).toHaveLength(2);
  expect(items).toMatchObject([
    {
      metadata: {
        namespace: "woodpecker-ci",
        name: "merge-submit-ci-image-pin",
      },
    },
    {
      metadata: {
        namespace: "woodpecker-ci",
        name: "merge-submit-cooklang-release",
      },
    },
  ]);
  const texts = [
    JSON.stringify(rendered),
    JSON.stringify(mergeCiIngress(release)),
  ];
  for (const text of texts) {
    expect(text).toContain("maintenance-ci-images");
    expect(text).toContain("publish");
    expect(text).not.toContain("verify");
    expect(text).not.toContain("merge-auth");
    expect(text).not.toContain("merge-provider");
  }
});
