import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  groupRenovateUpdates,
  RenovateRankingSnapshotSchema,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { rankLookupTargets } from "#activities/renovate/ranking-assess.ts";
import { parseRenovateLookupInventory } from "#activities/renovate/ranking-report.ts";
import { readRenovateSourceLookups } from "./ranking-source-lookups.ts";
import { readScopedMiseDeclarations } from "./ranking-mise-declarations.ts";

const factory = "https://factory.talos.dev";
const dockerfile = "packages/macos-cross-compiler/Dockerfile";
const catalogFile = "packages/version-catalog/src/catalog.json";
const dotfilesMise = "packages/dotfiles/private_dot_config/mise/config.toml";
const cctoolsPin = "1".repeat(40);
const libtapiPin = "2".repeat(40);
const nextCctoolsPin = "3".repeat(40);
const oldDigest = `sha256:${"4".repeat(64)}`;
const newDigest = `sha256:${"5".repeat(64)}`;
const publishedAt = "2026-10-01T12:00:00Z";
const now = new Date("2026-12-19T12:00:00Z");
const agePolicy = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
};
const packageRules = [
  {
    enabled: false,
    matchManagers: ["mise"],
    matchDepNames: ["fish"],
    matchFileNames: [".mise.toml"],
  },
  {
    enabled: false,
    matchManagers: ["mise"],
    matchDepNames: ["dotnet"],
    matchFileNames: [".mise.toml"],
  },
  {
    enabled: false,
    matchManagers: ["mise"],
    matchDepNames: ["java"],
    matchFileNames: [dotfilesMise],
    matchCurrentValue: "lts",
  },
  {
    enabled: false,
    matchPackageNames: ["@tsconfig/node24"],
    matchUpdateTypes: ["replacement"],
  },
];

const report = {
  repositories: {
    local: {
      packageFiles: {
        regex: [
          {
            packageFile: dockerfile,
            deps: [{ depName: "cctools-port", lookupFailed: true }],
          },
          {
            packageFile: catalogFile,
            deps: [
              {
                depName: "siderolabs/talos",
                datasource: "github-releases",
                currentValue: "1.14.8",
                updates: [
                  {
                    branchName: "renovate/talos-and-kubernetes",
                    updateType: "patch",
                    newValue: "1.14.10",
                    newVersion: "1.14.10",
                    releaseTimestamp: publishedAt,
                  },
                ],
              },
            ],
          },
          {
            packageFile: ".mise.toml",
            deps: [
              {
                depName: "dotnet-sdk",
                datasource: "dotnet-version",
                currentValue: "10.0.405",
              },
            ],
          },
        ],
        mise: [
          {
            packageFile: ".mise.toml",
            deps: [{ depName: "dotnet", skipReason: "unsupported-datasource" }],
          },
          {
            packageFile: dotfilesMise,
            deps: [{ depName: "java", skipReason: "unsupported-datasource" }],
          },
        ],
        bun: [
          {
            packageFile: "package.json",
            deps: [
              {
                depName: "@tsconfig/node24",
                datasource: "npm",
                currentValue: "^24.0.1",
                updates: [
                  {
                    updateType: "replacement",
                    newValue: "^26.0.0",
                    newName: "@tsconfig/node26",
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  },
};

test("requires a matching, successful Fish lookup before reconciling native mise", async () => {
  const dir = await fixture();
  try {
    await Bun.write(
      path.join(dir, ".mise.toml"),
      'fish = { version = "4.9.3", os = ["linux", "macos"] }\n',
    );
    const sourceLookups = await readScopedMiseDeclarations(dir);
    const packageFile = ".mise.toml";
    const fishRelease = {
      depName: "fish-shell/fish-shell",
      datasource: "github-releases",
      currentValue: "4.9.3",
    };
    function warnings(deps: unknown[]) {
      const packageFiles = {
        mise: [
          {
            packageFile,
            deps: [{ depName: "fish", skipReason: "unsupported-datasource" }],
          },
        ],
        regex: [{ packageFile, deps }],
      };
      return parseRenovateLookupInventory(
        { repositories: { local: { packageFiles } } },
        { ...agePolicy, packageRules },
        now,
        { sourceLookups },
      ).lookupWarnings;
    }
    expect(warnings([fishRelease])).toEqual([]);
    for (const deps of [
      [],
      [{ ...fishRelease, currentValue: "4.9.2" }],
      [{ ...fishRelease, lookupFailed: true }],
      [{ ...fishRelease, skipReason: "github-token-required" }],
      [{ ...fishRelease, datasource: "npm" }],
    ]) {
      expect(warnings(deps).join("\n")).toContain(
        "Incomplete lookup for fish in .mise.toml",
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function pin(name: string, arg: string, sha: string) {
  return `# renovate: datasource=git-refs depName=${name} packageName=https://github.com/tpoechtrager/${name} ref=HEAD\nARG ${arg}=${sha}\n`;
}

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "ranking-source-test-"));
  const nodes = ["liskov", "torvalds"].map((node, index) => ({
    node,
    repository: `metal-installer-secureboot/${String(index + 1).repeat(64)}`,
  }));
  await Promise.all([
    Bun.write(
      path.join(dir, dockerfile),
      pin("cctools-port", "CCTOOLS_COMMIT", cctoolsPin) +
        pin("apple-libtapi", "TBD_LIBRARY_COMMIT", libtapiPin),
    ),
    Bun.write(path.join(dir, ".mise.toml"), 'dotnet = "10.0.405"\n'),
    Bun.write(path.join(dir, dotfilesMise), 'java = "lts"\n'),
    ...nodes.map(({ node, repository }) =>
      Bun.write(
        path.join(dir, `packages/homelab/src/talos/${node}/patches/image.yaml`),
        `machine:\n  install:\n    image: factory.talos.dev/${repository}:v1.14.8@${oldDigest}\n`,
      ),
    ),
    Bun.write(
      path.join(dir, catalogFile),
      JSON.stringify({
        $schema: "./schema.json",
        schemaVersion: 1,
        entries: [
          {
            name: "siderolabs/talos",
            category: "upstream",
            artifactType: "source",
            management: {
              managed: true,
              datasource: "github-releases",
              versioning: "semver",
            },
            value: "1.14.8",
          },
          ...nodes.map(({ node, repository }) => ({
            name: `siderolabs/installer-${node}`,
            category: "upstream",
            artifactType: "image",
            management: {
              managed: true,
              datasource: "docker",
              versioning: "semver",
              registryUrl: factory,
              packageName: repository,
            },
            value: `v1.14.8@${oldDigest}`,
          })),
        ],
      }),
    ),
  ]);
  return dir;
}

function release(tag: string, prerelease = false) {
  return { tag_name: tag, published_at: publishedAt, draft: false, prerelease };
}

function mockUpstreams(failManifest = false) {
  const releases = [
    ...(failManifest ? [release("v1.14.10")] : []),
    release("v1.15.0-rc.0", true),
    release("v1.14.9"),
    release("v1.14.8"),
  ];
  const fetchImpl = async (resource: string, init?: RequestInit) => {
    const url = new URL(resource);
    if (url.hostname === "api.github.com") {
      if (url.pathname.endsWith("/commits/HEAD")) {
        return Response.json({
          sha: url.pathname.includes("/cctools-port/")
            ? nextCctoolsPin
            : libtapiPin,
          commit: { committer: { date: publishedAt } },
        });
      }
      if (url.pathname.endsWith("/siderolabs/talos/releases")) {
        return Response.json(releases);
      }
    }
    if (url.origin === factory && init?.method === "HEAD") {
      if (failManifest && url.pathname.endsWith("/v1.14.10")) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, {
        headers: {
          "docker-content-digest": url.pathname.endsWith("/v1.14.8")
            ? oldDigest
            : newDigest,
        },
      });
    }
    throw new Error(`Unexpected lookup ${url.origin}${url.pathname}.`);
  };
  return fetchImpl;
}

describe("Renovate authoritative source lookups", () => {
  test("preserves exact HEAD, coordinated installer manifests, and scoped policy exclusions", async () => {
    const repoDir = await fixture();
    try {
      const sourceLookups = await readRenovateSourceLookups({
        repoDir,
        githubToken: "unused-in-fixture",
        fetchImpl: mockUpstreams(),
      });
      const inventory = parseRenovateLookupInventory(
        report,
        { ...agePolicy, packageRules },
        now,
        { sourceLookups },
      );
      expect(inventory.incompleteLookups).toBe(0);
      expect(inventory.targets).toHaveLength(6);
      expect(
        inventory.targets.find(
          ({ target }) => target.packageName === "cctools-port",
        ),
      ).toMatchObject({
        branch: "renovate/apple-cctools-sources",
        target: {
          currentValue: "HEAD",
          targetValue: "HEAD",
          currentDigest: cctoolsPin,
          digest: nextCctoolsPin,
        },
        bake: { state: "ready", latestReleaseAt: "2026-10-01T12:00:00.000Z" },
      });
      const installers = inventory.targets.filter(({ target }) =>
        target.packageName.startsWith("siderolabs/installer-"),
      );
      expect(new Set(installers.map(({ branch }) => branch))).toEqual(
        new Set(["image-factory/talos-v1.14.9"]),
      );
      expect(
        installers.every(
          ({ target }) =>
            target.targetVersion === "v1.14.9" &&
            target.digest === newDigest &&
            target.registryUrl === `${factory}/`,
        ),
      ).toBe(true);
      expect(
        inventory.exclusions.some(
          ({ packageName }) => packageName === "@tsconfig/node24",
        ),
      ).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("keeps missing image manifests and a missing authoritative dotnet declaration visible", async () => {
    const repoDir = await fixture();
    try {
      const sourceLookups = await readRenovateSourceLookups({
        repoDir,
        githubToken: "unused-in-fixture",
        fetchImpl: mockUpstreams(true),
      });
      const incompleteReport = structuredClone(report);
      incompleteReport.repositories.local.packageFiles.regex.pop();
      const inventory = parseRenovateLookupInventory(
        incompleteReport,
        { ...agePolicy, packageRules },
        now,
        { sourceLookups },
      );
      expect(inventory.incompleteLookups).toBe(5);
      expect(inventory.lookupWarnings.join("\n")).toContain(
        "Incomplete lookup for dotnet",
      );
      expect(inventory.lookupWarnings.join("\n")).toContain(
        "Incomplete lookup for siderolabs/installer-liskov",
      );
      const unverified = inventory.targets.filter(
        ({ target }) => target.targetVersion === "v1.14.10",
      );
      expect(unverified).toHaveLength(4);
      expect(
        unverified.every(
          ({ target, blocker }) =>
            target.digest === null &&
            blocker?.includes("installer manifest") === true,
        ),
      ).toBe(true);
      const verified = inventory.targets.filter(
        ({ target }) => target.targetVersion === "v1.14.9",
      );
      expect(verified).toHaveLength(4);
      expect(verified.every(({ blocker }) => blocker === null)).toBe(true);
      const candidates = rankLookupTargets(inventory.targets, {
        advisories: new Map(),
        releases: new Map(),
      });
      const snapshot = RenovateRankingSnapshotSchema.parse({
        baseSha: cctoolsPin,
        scannedAt: now.toISOString(),
        coverage: "partial",
        warnings: inventory.warnings,
        candidates,
      });
      const talos = groupRenovateUpdates(snapshot, now.getTime()).find(
        ({ name }) => name === "siderolabs/talos",
      );
      expect(talos?.selected?.target.targetVersion).toBe("1.14.9");
      expect(
        talos?.alternatives.find(
          ({ target }) => target.targetVersion === "1.14.10",
        )?.candidate.blockers,
      ).toContain(
        "The upstream release timestamp or installer manifest could not be verified.",
      );
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
