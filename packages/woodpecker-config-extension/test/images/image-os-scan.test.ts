import { expect, test } from "vitest";
import { artifactPublicationSteps } from "#src/pipeline/lanes/artifacts.ts";
import { TEST_IMAGES } from "#test-identity";

test("scans fresh immutable images on main with read-only registry and vulnerability DB access", () => {
  const step = artifactPublicationSteps(TEST_IMAGES, {}).find(
    (candidate) => candidate.key === "image-os-vulnerability-scan",
  );
  expect(step?.defaultBranchOnly).toBe(true);
  expect(step?.dependsOn).toEqual(["images"]);
  expect(step?.commands).toContain(
    "bun --no-install scripts/ci/image-refresh/image-scan-inventory.ts",
  );
  const scanner = step?.orderedSteps?.[0];
  expect(scanner?.image).toBe(TEST_IMAGES.catalog["aquasec/trivy"]);
  expect(scanner?.secrets?.map((secret) => secret.env)).toEqual([
    "DOCKERHUB_READ_CONFIG_JSON",
  ]);
  expect(scanner?.volumes).toEqual([
    { claim: "woodpecker-trivy-db", path: "/woodpecker/trivy-db" },
  ]);
  expect(scanner?.commands.join("\n")).toContain("--pkg-types os");
  expect(scanner?.commands.join("\n")).toContain("--image-src remote");
});
