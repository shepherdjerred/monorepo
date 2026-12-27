import { describe, expect, test } from "vitest";
import { scannerSteps } from "#src/pipeline/lanes/scanners.ts";
import { selectSteps } from "#src/pipeline/select.ts";
import { TEST_IMAGES } from "#test-identity";

const PR_CONTEXT = {
  event: "pull_request",
  branch: "feature",
  defaultBranch: "main",
} as const;

describe("PR security scanner triggers and advisory exit handling", () => {
  test.each([
    "Directory.Packages.props",
    "packages/app/Directory.Packages.props",
    "packages/app/packages.lock.json",
    "gradle/libs.versions.toml",
    "packages/the-storm/client/gradle.lockfile",
    "composer.json",
    "packages/forum/composer.lock",
    "packages/python-tool/pyproject.toml",
    ".mise.toml",
    "mise.lock",
  ])("triggers trivy on pull_request when %s changes", (changedFile) => {
    const selected = selectSteps(scannerSteps(TEST_IMAGES), {
      ...PR_CONTEXT,
      changedFiles: [changedFile],
    });
    expect(selected.map((step) => step.key)).toContain("trivy");
  });

  test("keeps trivy and semgrep advisory on findings while propagating scanner crashes", () => {
    const steps = scannerSteps(TEST_IMAGES);
    const trivy = steps.find((step) => step.key === "trivy");
    const semgrep = steps.find((step) => step.key === "semgrep");
    expect(trivy?.commands.join("\n")).toContain("--exit-code 7");
    expect(trivy?.commands.join("\n")).toContain("exit 0");
    expect(trivy?.commands.join("\n")).toContain('exit "$trivy_status"');
    expect(semgrep?.commands.join("\n")).toContain("exit 0");
    expect(semgrep?.commands.join("\n")).toContain('exit "$semgrep_status"');
  });
});
