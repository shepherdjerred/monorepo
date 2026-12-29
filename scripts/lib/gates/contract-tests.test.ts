import { expect, test } from "vitest";
import {
  contractFix,
  contractRuns,
  contractTestsFor,
  SELECTOR_TESTS,
} from "./contract-tests.ts";

const imageInputs = "ci/scripts/images/application-image-inputs.test.ts";
test("checks Dockerfile pins and smoke inputs once across overlapping edits", () => {
  const config = "scripts/renovate-config.test.ts";
  const media = "packages/media/Dockerfile";
  expect(contractTestsFor([media])).toEqual([
    ...SELECTOR_TESTS,
    config,
    imageInputs,
  ]);
  expect(contractTestsFor(["ci/application-image-smoke.Dockerfile"])).toEqual([
    ...SELECTOR_TESTS,
    imageInputs,
  ]);
  for (const image of [
    "ci/ci-image/Dockerfile",
    "ci/ci-playwright/Dockerfile",
  ]) {
    expect(contractTestsFor([image])).toEqual([...SELECTOR_TESTS, config]);
  }
  expect(contractTestsFor([imageInputs])).toEqual([imageInputs]);
  const selected = contractTestsFor([
    media,
    "packages/mail/Dockerfile",
    "ci/scripts/images/smoke-app-in-image.ts",
    "renovate.json",
    config,
    imageInputs,
  ]);
  const runs = [...contractRuns(selected)];
  expect(runs).toHaveLength(1);
  expect(runs[0]?.files).toEqual(selected);
  expect(new Set(selected).size).toBe(selected.length);
  expect(runs[0]?.args).toContain(
    "--exclude=checks/deps/renovate-config.test.ts",
  );
  expect(
    contractTestsFor([
      "packages/media/src/client/main.tsx",
      "packages/media/Dockerfile.md",
    ]),
  ).toEqual([]);
});

test("checks the image smoke table against its registration reader", () => {
  const smoke = "ci/scripts/images/smoke-app-in-image.ts";
  const reader = "scripts/checks/service-registration/inputs.ts";
  const registration = "scripts/checks/service-registration.test.ts";
  expect(contractTestsFor([smoke])).toEqual([registration, imageInputs]);
  for (const file of [reader, registration])
    expect(contractTestsFor([file])).toEqual([registration]);
  expect(contractTestsFor([smoke, reader, registration, "Dockerfile"])).toEqual(
    [...SELECTOR_TESTS, registration, imageInputs],
  );
  expect(
    contractTestsFor(["ci/scripts/images/smoke-app-in-image.test.ts"]),
  ).toEqual([]);
  expect(contractFix(registration)).toBe(
    "cd scripts && bun --no-install --bun vitest --config ../vitest.config.ts run checks/service-registration.test.ts",
  );
});
