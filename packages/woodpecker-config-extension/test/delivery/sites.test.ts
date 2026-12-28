import { expect, test } from "vitest";
import { z } from "zod";
import { STAGE_SITE_ARCHIVES } from "#src/pipeline/lanes/site-archive-handoff.ts";
import { routeSteps } from "#src/pipeline/routing.ts";
import { selectSteps } from "#src/pipeline/select.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";
import { TEST_IMAGES, testPipelineSteps } from "#test-identity";

const siteInputs = [
  "verify",
  "playwright-e2e",
  "playwright-apps-e2e",
  "playwright-media-e2e",
  "resume-build",
];

test("every static producer publishes immutable archives with no activation credential or deployment dependency", async () => {
  const steps = testPipelineSteps();
  const step = steps.find((entry) => entry.key === "sites");
  if (step === undefined) throw new Error("Site producer missing");
  const builds = step.commands.filter((command) =>
    command.includes("scripts/release/deploy-site.ts"),
  );
  const storagePolicy = z
    .object({ siteBuckets: z.array(z.string()) })
    .parse(
      await Bun.file(
        new URL(
          "../../../homelab/src/delivery-storage-policy.json",
          import.meta.url,
        ),
      ).json(),
    );
  const expectedNonScoutSites = storagePolicy.siteBuckets.filter(
    (bucket) => !bucket.startsWith("scout-frontend"),
  );
  expect(expectedNonScoutSites.length).toBeGreaterThan(0);
  expect(builds).toHaveLength(expectedNonScoutSites.length);
  for (const command of builds) expect(command).toContain(" --archive");
  expect(step.commands).toContain(
    "bun --no-install scripts/ci/write-site-archive-handoff.ts",
  );
  expect(step.dependsOn).toEqual([...siteInputs, "scout-site-archives"]);
  expect(step.concurrency).toEqual({ limit: 1, group: "site-archives" });
  expect(
    step.secrets?.some((secret) =>
      /SEAWEEDFS_SITES|CLOUDFLARE|ARGOCD|TOFU/u.test(secret.key),
    ),
  ).toBe(false);
  expect(step.secrets?.map((secret) => secret.key)).toContain(
    "DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY",
  );
  expect(
    step.commands.some((command) =>
      /homelab-release-admission|purge|s3 sync/u.test(command),
    ),
  ).toBe(false);
  expect(steps.some((entry) => entry.key === "publish")).toBe(true);
});

test("Delivery joins both archive producers after they share the two main RAM slots", () => {
  const main = { event: "push", branch: "main", defaultBranch: "main" };
  const graph = buildPipelineSteps({
    images: TEST_IMAGES,
    changedBase: "base",
    deliveryPublication: true,
  });
  const selected = selectSteps(graph, { ...main, changedFiles: [] });
  const steps = routeSteps(selected, {
    ...main,
    draft: false,
    ramWorkspace: true,
  });
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const sites = byKey.get("sites");
  const scout = byKey.get("scout-site-archives");
  const serial = testPipelineSteps().find((step) => step.key === "sites");
  if (!sites || !scout || !serial) throw new Error("Missing site producer");

  expect(sites.commands).toEqual([
    ...serial.commands.slice(0, -1),
    STAGE_SITE_ARCHIVES,
  ]);
  expect(sites.secrets).toEqual(serial.secrets);
  expect(sites.dependsOn).toEqual(siteInputs);
  expect(scout.dependsOn).toEqual(["images"]);
  expect(sites.concurrency).toEqual({
    limit: 1,
    group: "independent-site-archives",
  });
  expect(scout.concurrency).toEqual({ limit: 1, group: "site-archives" });
  expect(byKey.get("delivery-publish")?.dependsOn).toEqual(
    expect.arrayContaining([sites.key, scout.key]),
  );

  // Both producers follow verify, so the three RAM workflows can only
  // occupy two slots at once, even on a push that selects every site.
  expect(byKey.get("images")?.dependsOn).toContain("verify");
  expect(
    steps
      .filter((step) => step.agentLabels?.["ci-pool"] === "main-ram")
      .map((step) => step.key)
      .toSorted(),
  ).toEqual(["scout-site-archives", "sites", "verify"]);
});
