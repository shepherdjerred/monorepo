import { expect, test } from "vitest";
import { z } from "zod";
import {
  groupNameFor,
  loadRenovateConfig,
  root,
} from "../../checks/deps/renovate-config.ts";

test("trusted refresh runner uses the same pinned Trivy image as the catalog", async () => {
  const dockerfile = await Bun.file(`${root}/ci/ci-image/Dockerfile`).text();
  const catalog = z
    .object({
      entries: z.array(z.object({ name: z.string(), value: z.string() })),
    })
    .parse(
      await Bun.file(
        `${root}/packages/version-catalog/src/catalog.json`,
      ).json(),
    );
  const entry = catalog.entries.find(
    (candidate: { name: string }) => candidate.name === "aquasec/trivy",
  );
  if (entry === undefined) throw new Error("Trivy catalog entry missing");
  expect(dockerfile).toContain(
    `FROM docker.io/aquasec/trivy:${entry.value} AS image-refresh-trivy`,
  );
});

test("Renovate groups the verifier image with the catalog Trivy pin", async () => {
  const config = await loadRenovateConfig();
  for (const subject of [
    {
      manager: "dockerfile",
      file: "ci/ci-image/Dockerfile",
      datasource: "docker",
      depName: "docker.io/aquasec/trivy",
      packageName: "docker.io/aquasec/trivy",
    },
    {
      manager: "custom.regex",
      file: "packages/version-catalog/src/catalog.json",
      datasource: "docker",
      depName: "aquasec/trivy",
      packageName: "aquasec/trivy",
    },
  ])
    expect(groupNameFor(config.packageRules, subject)).toBe("Trivy");
});
