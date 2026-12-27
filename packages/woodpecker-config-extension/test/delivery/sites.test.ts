import { expect, test } from "vitest";
import { z } from "zod";
import { testPipelineSteps } from "#test-identity";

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
  expect(step.dependsOn).toEqual([
    "verify",
    "playwright-e2e",
    "playwright-apps-e2e",
    "playwright-media-e2e",
    "resume-build",
    "scout-site-archives",
  ]);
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
