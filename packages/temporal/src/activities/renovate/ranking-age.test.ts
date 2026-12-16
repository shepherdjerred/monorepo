import { describe, expect, test } from "vitest";

import { AgeConfigSchema, bakeForUpdate } from "./ranking-age.ts";

const now = new Date("2026-11-29T19:37:03.208Z");
const repoConfig = AgeConfigSchema.parse(
  await Bun.file(
    new URL("../../../../../renovate.json", import.meta.url),
  ).json(),
);

describe("Renovate release-age policy", () => {
  test("keeps recent registry releases waiting under the repository's policy", () => {
    expect(
      bakeForUpdate({
        config: repoConfig,
        lookupName: "chalk",
        datasource: "npm",
        update: {
          updateType: "patch",
          releaseTimestamp: "2026-11-01T00:00:00Z",
        },
        now,
      }),
    ).toMatchObject({
      state: "waiting",
      eligibleAt: "2026-12-01T00:30:00.000Z",
    });
  });

  test("admits an exact release whose timestamp has passed the repository's age gate", () => {
    expect(
      bakeForUpdate({
        config: repoConfig,
        lookupName: "chalk",
        datasource: "npm",
        update: {
          updateType: "patch",
          releaseTimestamp: "2026-10-01T00:00:00Z",
        },
        now,
      }),
    ).toMatchObject({
      state: "ready",
      eligibleAt: "2026-10-31T00:30:00.000Z",
    });
  });

  test.each([
    "digest",
    "pinDigest",
    "replacement",
    "pin",
    "rollback",
    "lockFileMaintenance",
    "lockfileUpdate",
    "bump",
    "patch",
  ])("requires an exact date and the full age for %s", (updateType) => {
    const check = (releaseTimestamp?: string) =>
      bakeForUpdate({
        config: repoConfig,
        lookupName: "library/nginx",
        datasource: "docker",
        now,
        update: { updateType, releaseTimestamp },
      });
    expect(check()).toMatchObject({ state: "unknown", eligibleAt: null });
    expect(check("2026-11-01T00:00:00Z")).toMatchObject({
      state: "waiting",
      eligibleAt: "2026-12-01T00:30:00.000Z",
    });
  });

  test.each([
    "not-a-date",
    "2026-02-30T00:00:00Z",
    "2026-10-01",
    "2026-10-01T00:00:00",
    "0",
  ])("rejects an ambiguous or invalid release date %s", (releaseTimestamp) => {
    expect(
      bakeForUpdate({
        config: repoConfig,
        lookupName: "chalk",
        datasource: "npm",
        update: { releaseTimestamp },
        now,
      }),
    ).toMatchObject({ state: "unknown", eligibleAt: null });
  });

  test.each([
    { minimumReleaseAge: "0 days" },
    { minimumReleaseAge: "29 days" },
    { minimumReleaseAge: null },
    { minimumReleaseAgeBehaviour: "timestamp-optional" },
    { internalChecksFilter: "flexible" },
    { packageRules: [{ internalChecksFilter: "none" }] },
    {
      packageRules: [
        { matchPackageNames: ["talos"], minimumReleaseAge: "0 days" },
      ],
    },
    {
      packageRules: [
        { matchDatasources: ["git-refs"], minimumReleaseAge: "0 days" },
      ],
    },
    { docker: { minimumReleaseAge: "0 days" } },
  ])("holds weaker or scoped policy %j even for older targets", (override) => {
    expect(
      bakeForUpdate({
        config: { ...repoConfig, ...override },
        lookupName: "talos",
        datasource: "git-refs",
        update: { releaseTimestamp: "2026-09-12T00:00:00Z" },
        now,
      }),
    ).toMatchObject({ state: "unknown", eligibleAt: null });
  });

  test.each([false, true])(
    "preserves a stricter policy with pending checks set to %s",
    (pendingChecks) => {
      const result = bakeForUpdate({
        config: {
          ...repoConfig,
          minimumReleaseAge: "6 weeks",
          minimumReleaseAgeBuffer: "2 hours",
        },
        lookupName: "library/nginx",
        datasource: "docker",
        update: {
          updateType: "digest",
          releaseTimestamp: "2026-10-01T01:00:00+01:00",
          pendingChecks,
        },
        now,
      });
      expect(result).toMatchObject({
        state: pendingChecks ? "unknown" : "ready",
        latestReleaseAt: "2026-10-01T00:00:00.000Z",
        eligibleAt: "2026-11-12T02:00:00.000Z",
      });
    },
  );

  test.each([
    ["xenforo", "custom.xenforo"],
    ["the-storm/CoreProtect", "custom.storm-coreprotect"],
    ["unmined/unmined-cli", "custom.unmined"],
  ])("holds undated manual feed %s", (lookupName, datasource) => {
    expect(
      bakeForUpdate({
        config: repoConfig,
        lookupName,
        datasource,
        update: { updateType: "patch" },
        now,
      }),
    ).toMatchObject({ state: "unknown", eligibleAt: null });
  });

  test("still holds proposals when an age rule has an unsupported selector", () => {
    expect(
      bakeForUpdate({
        config: {
          ...repoConfig,
          packageRules: [
            ...(repoConfig.packageRules ?? []),
            { matchFileNames: ["package.json"], minimumReleaseAge: "2 days" },
          ],
        },
        lookupName: "chalk",
        datasource: "npm",
        update: {
          updateType: "patch",
          releaseTimestamp: "2026-10-01T00:00:00Z",
        },
        now,
      }),
    ).toMatchObject({
      state: "unknown",
      reason: "Release-age policy needs verification.",
    });
  });
});
