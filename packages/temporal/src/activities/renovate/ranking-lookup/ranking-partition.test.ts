import { describe, expect, test } from "vitest";
import { canBundleTogether } from "#activities/renovate/bundle-policy.ts";
import { rankLookupTargets } from "#activities/renovate/ranking-assess.ts";
import { parseRenovateLookupInventory } from "#activities/renovate/ranking-report.ts";

const now = new Date("2026-12-23T12:00:00Z");
const policy = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
};
const OLD = "2026-11-10T00:00:00Z";
const NEW = "2026-12-16T00:00:00Z";

type Move = {
  file: string;
  from: string;
  to: string;
  released: string;
  name?: string;
};

function rank(moves: readonly Move[], packageRules: readonly unknown[] = []) {
  const inventory = parseRenovateLookupInventory(
    {
      repositories: {
        local: {
          packageFiles: {
            bun: moves.map(({ file, from, to, released, name = "router" }) => ({
              packageFile: file,
              deps: [
                {
                  depName: name,
                  datasource: "npm",
                  currentValue: from,
                  currentVersion: from,
                  updates: [
                    {
                      branchName: "renovate/router",
                      updateType: "patch",
                      newValue: to,
                      newVersion: to,
                      releaseTimestamp: released,
                    },
                  ],
                },
              ],
            })),
          },
        },
      },
    },
    { ...policy, packageRules },
    now,
  );
  return rankLookupTargets(inventory.targets, {
    advisories: new Map(),
    releases: new Map(),
  });
}

const media = {
  file: "packages/media/package.json",
  from: "8.4.0",
  to: "8.5.2",
  released: OLD,
};
const app = {
  file: "packages/app/package.json",
  from: "8.5.3",
  to: "8.5.5",
  released: NEW,
};
const streambot = { ...app, file: "packages/streambot/package.json" };

describe("independent versions of one package", () => {
  test("assesses each part on its own dates", () => {
    const candidates = rank([app, media, streambot]);
    expect(
      candidates.map(({ bake, targets }) => [
        bake.state,
        targets.map(({ filePath }) => filePath),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["ready", [media.file]],
        ["waiting", [app.file, streambot.file]],
      ]),
    );
    expect(candidates).toHaveLength(2);
    const [left, right] = candidates;
    if (left === undefined || right === undefined)
      throw new Error("Expected two candidates.");
    expect(left.id).not.toBe(right.id);
    // Both edit bun.lock, but each owns a different manifest.
    expect(canBundleTogether(left, right)).toBe(true);
  });

  test.each<[string, Move[], unknown[]]>([
    [
      "a groupName rule covers the package",
      [media, app],
      [{ groupName: "router", matchPackageNames: ["router"] }],
    ],
    [
      "the branch holds another package",
      [media, app, { ...media, name: "router-dom" }],
      [],
    ],
    [
      "mirrored pins of one version were offered different targets",
      [media, { ...app, from: media.from }],
      [],
    ],
    [
      "every declaration moves to the same version",
      [media, { ...media, file: app.file, from: "8.4.1" }],
      [],
    ],
    [
      "one manifest declares the package twice",
      [media, { ...app, file: media.file }],
      [],
    ],
    [
      "a third pin links both versions",
      [media, app, { ...app, file: streambot.file, from: media.from }],
      [],
    ],
  ])("stays one candidate when %s", (_, moves, rules) => {
    expect(rank(moves, rules)).toHaveLength(1);
  });
});
