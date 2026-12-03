import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createScratchWorkspace } from "#activities/remediation/codex-pr-remediation-git.ts";
import { describe, expect, test } from "vitest";
import { assertRankedBunIntegrity } from "./bundle-bun.ts";
import { actualPinFile, expectedPinFile } from "./bundle-pins.ts";

const digest = `sha512-${"A".repeat(86)}==`;
const otherDigest = `sha512-B${"A".repeat(85)}==`;
const path = "packages/app/package.json";
const catalogRange = "^1.2.0";

function target(fields: Partial<RenovateTarget> = {}): RenovateTarget {
  return {
    manager: "bun",
    datasource: "npm",
    packageName: "example",
    filePath: path,
    currentValue: "^1.0.0",
    targetValue: catalogRange,
    currentVersion: "1.0.0",
    targetVersion: "1.2.3",
    currentDigest: null,
    digest,
    ...fields,
  };
}

function resolution(version = "1.2.3", integrity = digest) {
  return [`example@${version}`, "", {}, integrity];
}

async function verify(lock: Record<string, unknown>, proposal: RenovateTarget) {
  const scratch = await createScratchWorkspace("bundle-bun-integrity");
  try {
    await Bun.write(
      `${scratch.repoDir}/bun.lock`,
      JSON.stringify({ lockfileVersion: 2, ...lock }),
      { createPath: true },
    );
    await assertRankedBunIntegrity(
      { repoDir: scratch.repoDir, trackedPaths: new Set(["bun.lock"]) },
      [proposal],
    );
  } finally {
    await scratch.cleanup();
  }
}

describe("Bun npm tarball integrity", () => {
  test("matches the manifest without inserting the registry digest", () => {
    const before = '{"dependencies":{"example":"^1.0.0"}}';
    const after = '{"dependencies":{"example":"^1.2.0"}}';
    expect(expectedPinFile(path, before, [target()])).toBe(
      actualPinFile(path, after),
    );
    expect(
      expectedPinFile(path, before, [target({ digest: "sha256:old" })]),
    ).toBeUndefined();
    expect(
      expectedPinFile(path, before, [
        target({ digest: `sha512-${"A".repeat(85)}B==` }),
      ]),
    ).toBeUndefined();
    expect(
      expectedPinFile(path, before, [target({ datasource: "docker" })]),
    ).toBeUndefined();
  });

  test("requires the exact local workspace resolution and integrity", async () => {
    const lock = {
      workspaces: {
        "": { name: "root", dependencies: { example: "^1.0.0" } },
        "packages/app": {
          name: "@app/main",
          dependencies: { example: catalogRange },
        },
      },
      packages: {
        example: resolution(),
        "@app/main/example": resolution(),
      },
    };
    await expect(verify(lock, target())).resolves.toBeUndefined();
    for (const invalid of [
      resolution("1.2.4"),
      resolution("1.2.3", otherDigest),
    ]) {
      await expect(
        verify(
          {
            ...lock,
            packages: { ...lock.packages, "@app/main/example": invalid },
          },
          target(),
        ),
      ).rejects.toThrow("did not match the exact ranked version");
    }
    await expect(
      verify(lock, target({ filePath: "packages/unknown/package.json" })),
    ).rejects.toThrow("did not match the exact ranked version");
  });

  test("matches every catalog consumer and rejects unused catalog entries", async () => {
    const lock = {
      workspaces: {
        "": { name: "repo" },
        "packages/app": {
          name: "@app/main",
          dependencies: { example: "catalog:" },
        },
        "packages/next": {
          name: "@app/next",
          devDependencies: { example: "catalog:" },
        },
      },
      catalog: { example: catalogRange },
      packages: { example: resolution() },
    };
    const proposal = target({ filePath: "package.json" });
    await expect(verify(lock, proposal)).resolves.toBeUndefined();
    await expect(
      verify(
        {
          ...lock,
          packages: {
            ...lock.packages,
            "@app/next/example": resolution("1.2.3", otherDigest),
          },
        },
        proposal,
      ),
    ).rejects.toThrow("did not match the exact ranked version");
    await expect(
      verify({ ...lock, workspaces: { "": { name: "repo" } } }, proposal),
    ).rejects.toThrow("did not match the exact ranked version");
  });

  test("uses unscoped override resolutions for transitive or platform-specific packages", async () => {
    const lock = {
      workspaces: { "": { name: "root" } },
      overrides: { example: catalogRange },
      packages: { "native-parent/example": resolution() },
    };
    const proposal = target({ filePath: "package.json" });
    await expect(verify(lock, proposal)).resolves.toBeUndefined();
    await expect(
      verify(
        {
          ...lock,
          packages: {
            ...lock.packages,
            "another-parent/example": resolution("1.0.0"),
          },
        },
        proposal,
      ),
    ).rejects.toThrow("did not match the exact ranked version");
  });
});
