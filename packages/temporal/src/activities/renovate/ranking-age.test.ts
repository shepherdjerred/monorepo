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

  test("applies the Docker digest exception only to matching updates", () => {
    const docker = {
      config: repoConfig,
      lookupName: "library/nginx",
      datasource: "docker",
      now,
    };
    expect(
      bakeForUpdate({ ...docker, update: { updateType: "digest" } }),
    ).toMatchObject({ state: "ready", eligibleAt: null });
    expect(
      bakeForUpdate({
        ...docker,
        update: { updateType: "digest", pendingChecks: true },
      }),
    ).toMatchObject({ state: "unknown" });
    expect(
      bakeForUpdate({
        ...docker,
        update: {
          updateType: "patch",
          releaseTimestamp: "2026-11-01T00:00:00Z",
        },
      }),
    ).toMatchObject({
      state: "waiting",
      eligibleAt: "2026-12-01T00:30:00.000Z",
    });
  });

  test.each([
    ["xenforo", "custom.xenforo"],
    ["the-storm/CoreProtect", "custom.storm-coreprotect"],
    ["unmined/unmined-cli", "custom.unmined"],
  ])(
    "allows timestamp-free manual feed %s without changing other policies",
    (lookupName, datasource) => {
      expect(
        bakeForUpdate({
          config: repoConfig,
          lookupName,
          datasource,
          update: { updateType: "patch" },
          now,
        }),
      ).toMatchObject({ state: "ready", eligibleAt: null });
    },
  );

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
