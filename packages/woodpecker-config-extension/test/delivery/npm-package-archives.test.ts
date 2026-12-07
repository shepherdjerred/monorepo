import { expect, test } from "vitest";
import { deliveryPublicationSteps } from "#src/pipeline/lanes/delivery.ts";
import { npmPackageArchiveSteps } from "#src/pipeline/lanes/npm-packages.ts";
import { selectSteps } from "#src/pipeline/select.ts";
import { buildPipelineSteps } from "#src/pipeline/steps.ts";

const TEST_IMAGES = {
  base: "ci-base-image",
  playwright: "ci-browser-image",
  catalog: {
    "aquasec/trivy": "trivy-image",
    "semgrep/semgrep": "semgrep-image",
    "texlive/texlive": "texlive-image",
    "grafana/tempo": "tempo-image",
    "mikefarah/yq": "yq-image",
    "pgsty/silo": "silo-image",
    "plexinc/pms-docker": `plexinc/pms-docker:1.43.4.10903-e5521bd8c-amd64@sha256:${"c".repeat(64)}`,
  },
};

function testPipelineSteps() {
  return buildPipelineSteps({
    images: TEST_IMAGES,
    changedBase: "base",
    imageReleaseBase: "base",
  });
}

function publishCommands(): string {
  return (
    testPipelineSteps()
      .find((step) => step.key === "publish")
      ?.commands.join("\n") ?? ""
  );
}

test("the npm archive producer freezes channel tarballs on main with no npm credential", () => {
  const [step] = npmPackageArchiveSteps(TEST_IMAGES);
  expect(step).toMatchObject({
    key: "npm-package-archives",
    defaultBranchOnly: true,
    dependsOn: ["verify"],
  });
  expect(step?.changed).toBeUndefined();
  expect(step?.commands).toContain(
    "bun --no-install scripts/ci/publish-npm-package-archives.ts",
  );
  expect(step?.secrets?.map((grant) => grant.env).sort()).toEqual([
    "DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID",
    "DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY",
    "GITHUB_DOWNLOAD_TOKEN",
    "SEAWEEDFS_HANDOFF_ACCESS_KEY_ID",
    "SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY",
  ]);
});

test("registration waits for the tarballs, and pull requests never reach them", () => {
  const publication = deliveryPublicationSteps(TEST_IMAGES, true, true).find(
    (step) => step.key === "delivery-publish",
  );
  expect(publication?.dependsOn).toContain("npm-package-archives");
  const steps = testPipelineSteps();
  const select = (event: "push" | "pull_request") =>
    selectSteps(steps, {
      event,
      branch: "main",
      defaultBranch: "main",
      changedFiles: ["packages/webring/src/index.ts"],
    }).map((step) => step.key);
  expect(select("push")).toContain("npm-package-archives");
  expect(select("pull_request")).not.toContain("npm-package-archives");
});

test("CI does not publish webring to npm because the channel deployment owns it", () => {
  expect(publishCommands()).not.toMatch(/webring/u);
  expect(publishCommands()).toContain(
    "bun --no-install run --cwd packages/astro-opengraph-images publish:npm",
  );
});

test("publish installs @shepherdjerred/root-scripts before running release scripts", () => {
  expect(publishCommands()).toContain(
    "filters=(--filter '@shepherdjerred/root-scripts')",
  );
});
