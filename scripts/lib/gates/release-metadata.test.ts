import path from "node:path";
import { expect, test } from "vitest";
import {
  NPM_PACKAGE_POLICIES,
  packageJsonHasConsumerChange,
} from "../npm-release-eligibility.ts";
import { contractTestsFor } from "./contract-tests.ts";

const contract = "scripts/lib/gates/release-metadata.test.ts";
const classifier = "scripts/lib/npm-release-eligibility.ts";

test.each(NPM_PACKAGE_POLICIES)(
  "classifies every metadata key in $packageJsonPath",
  async ({ packageJsonPath }) => {
    const manifest = await Bun.file(
      path.resolve(import.meta.dir, "../../..", packageJsonPath),
    ).text();
    // With equal inputs the classifier cannot stop at an earlier consumer change.
    expect(
      packageJsonHasConsumerChange(manifest, manifest, packageJsonPath),
    ).toBe(false);
  },
);

test("selects the release check once for policy and published manifest edits", () => {
  const inputs = [
    classifier,
    contract,
    "release-please-config.json",
    ...NPM_PACKAGE_POLICIES.map((p) => p.packageJsonPath),
  ];
  for (const file of inputs)
    expect(contractTestsFor([file])).toContain(contract);
  expect(contractTestsFor(inputs)).toEqual([contract]);
  expect(
    contractTestsFor(["packages/other/package.json", "package.json"]),
  ).not.toContain(contract);
});
