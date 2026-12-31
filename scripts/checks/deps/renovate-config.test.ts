import { expect, test } from "vitest";
import {
  groupNameFor,
  loadRenovateConfig,
  matchesName,
} from "./renovate-config.ts";

const workerBinary = {
  manager: "custom.regex",
  file: "packages/temporal/Dockerfile",
  datasource: "github-releases",
  depName: "aquasecurity/trivy",
  packageName: "aquasecurity/trivy",
};
const catalogImage = {
  manager: "custom.regex",
  file: "packages/version-catalog/src/catalog.json",
  datasource: "docker",
  depName: "aquasec/trivy",
  packageName: "aquasec/trivy",
};

test("MSTest uses the exact global.json SDK pin without changing NuGet ranges elsewhere", async () => {
  const { packageRules } = await loadRenovateConfig();
  expect(packageRules).toContainEqual(
    expect.objectContaining({
      matchManagers: ["nuget"],
      matchDepTypes: ["msbuild-sdk"],
      matchFileNames: ["global.json"],
      matchPackageNames: ["MSTest.Sdk"],
      versioning: "semver",
      rangeStrategy: "bump",
    }),
  );
});

test("Renovate groups the Temporal worker's Trivy with the catalog image", async () => {
  const { packageRules } = await loadRenovateConfig();
  for (const subject of [workerBinary, catalogImage])
    expect(groupNameFor(packageRules, subject)).toBe("Trivy");
  expect(
    groupNameFor(packageRules, {
      ...catalogImage,
      depName: "aquasec/other",
      packageName: "aquasec/other",
    }),
  ).not.toBe("Trivy");
});

test("a rule groups a dependency only when every matcher holds, and the last one wins", () => {
  const matching = {
    groupName: "first",
    matchManagers: ["custom.regex"],
    matchDatasources: ["docker"],
    matchFileNames: ["packages/**"],
    matchPackageNames: ["aquasec/trivy"],
    matchDepNames: ["/^aquasec//"],
  };
  expect(groupNameFor([matching], catalogImage)).toBe("first");
  expect(
    groupNameFor([matching, { groupName: "last" }, {}], catalogImage),
  ).toBe("last");
  for (const mismatch of [
    { matchManagers: ["npm"] },
    { matchDatasources: ["npm"] },
    { matchFileNames: ["ci/**"] },
    { matchPackageNames: ["other"] },
    { matchDepNames: ["/^other/"] },
  ])
    expect(
      groupNameFor([{ ...matching, ...mismatch }], catalogImage),
    ).toBeUndefined();
});

test("a name matches by regex, glob, or exact text in any case", () => {
  expect(matchesName(undefined, "anything")).toBe(true);
  expect(matchesName(["/^aqua/"], "aquasec/trivy")).toBe(true);
  expect(matchesName(["aquasec/*"], "aquasec/trivy")).toBe(true);
  expect(matchesName(["AquaSec/Trivy"], "aquasec/trivy")).toBe(true);
  expect(matchesName(["aquasec"], "aquasec/trivy")).toBe(false);
});
