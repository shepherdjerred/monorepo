import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileOperations } from "#filesystem/operations.ts";
import type { MediaFileRoots } from "#filesystem/operations-types.ts";
import {
  DAY_MS,
  evaluateQuarantinePurge,
  evaluateRetention,
  RETENTION_DEFAULTS,
  type RetentionInput,
} from "#domain/retention.ts";
import {
  isUpgradeLocked,
  type UpgradeLockReader,
} from "#automation/variants/acquisition-filter.ts";

const temporaryRoots: string[] = [];
afterEach(async () => {
  for (const root of temporaryRoots.splice(0))
    await rm(root, { recursive: true, force: true });
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function createUpgradeLockReader(
  intentLocked: boolean,
  asset: { upgradeLocked: boolean } | null,
): UpgradeLockReader {
  return {
    mediaIntent: {
      findUnique: () => Promise.resolve({ upgradeLocked: intentLocked }),
    },
    assetCoverage: {
      findFirst: () =>
        Promise.resolve(
          asset === null
            ? null
            : { asset: { ...asset, properties: { releaseId: "current" } } },
        ),
    },
  };
}

async function createTempRoots(): Promise<MediaFileRoots> {
  const root = await mkdtemp(
    path.join(await realpath(tmpdir()), "media-quarantine-safety-"),
  );
  temporaryRoots.push(root);
  const roots: MediaFileRoots = {
    downloads: path.join(root, "downloads"),
    library: path.join(root, "library"),
    control: path.join(root, "control"),
  };
  await Promise.all(Object.values(roots).map((dir) => mkdir(dir)));
  return roots;
}

describe("quarantine, restore, purge, and upgrade-lock safety invariants", () => {
  it("quarantines, restores, and purges only checksum-verified files and rejects tampered bytes", async () => {
    const roots = await createTempRoots();
    const content = "verified-video-bytes";
    const checksum = sha256(content);
    const relative = "Example (2024)/Example (2024).mkv";
    const libraryFile = path.join(roots.library, relative);
    await mkdir(path.dirname(libraryFile), { recursive: true });
    await writeFile(libraryFile, content);

    const ops = new FileOperations(roots, {
      authorize: () => Promise.resolve(),
      minimumFreeBytes: 0,
    });

    // Wrong checksum must be rejected before moving the library file.
    await expect(
      ops.quarantine({
        operationId: "q-bad",
        quarantineId: "item-1",
        libraryPath: relative,
        sha256: sha256("other-bytes"),
      }),
    ).rejects.toThrow();
    expect(await readFile(libraryFile, "utf8")).toBe(content);

    // Valid quarantine moves the file out of the library into control/quarantine.
    await ops.quarantine({
      operationId: "q-1",
      quarantineId: "item-1",
      libraryPath: relative,
      sha256: checksum,
    });
    await expect(access(libraryFile)).rejects.toThrow();
    const quarantinedFile = path.join(roots.control, "quarantine/item-1");
    expect(await readFile(quarantinedFile, "utf8")).toBe(content);

    // Restore puts the exact verified bytes back into the library.
    await ops.restore({
      operationId: "r-1",
      quarantineId: "item-1",
      libraryPath: relative,
      sha256: checksum,
    });
    expect(await readFile(libraryFile, "utf8")).toBe(content);
    await expect(access(quarantinedFile)).rejects.toThrow();

    // Quarantine again and purge removes the quarantined copy cleanly.
    await ops.quarantine({
      operationId: "q-2",
      quarantineId: "item-2",
      libraryPath: relative,
      sha256: checksum,
    });
    await ops.purge({
      operationId: "p-1",
      quarantineId: "item-2",
      sha256: checksum,
    });
    await expect(access(libraryFile)).rejects.toThrow();
    await expect(
      access(path.join(roots.control, "quarantine/item-2")),
    ).rejects.toThrow();
  });

  it("blocks quarantine during active playback, active holds, or incomplete warning/quarantine windows", () => {
    const now = 30 * DAY_MS;
    const base: RetentionInput = {
      now,
      generation: 1,
      decisionGeneration: 1,
      owned: true,
      identityConfirmed: true,
      activePlayback: false,
      operationInProgress: false,
      holds: [],
      requesters: [
        {
          userId: "member-1",
          owner: false,
          watched: true,
          observedAt: now,
          warningAcceptedAt: now - 7 * DAY_MS,
          warningFailed: false,
        },
      ],
    };

    expect(evaluateRetention({ ...base, activePlayback: true })).toEqual({
      state: "protected",
      reason: "active_playback",
    });
    expect(
      evaluateRetention({
        ...base,
        holds: [{ isPin: true, until: null }],
      }).state,
    ).toBe("protected");

    const quarantinedAt = now - RETENTION_DEFAULTS.quarantineMs;
    const purgeInput = {
      now,
      quarantinedAt,
      purgeAfter: now,
      hasManifest: true,
    };
    expect(evaluateQuarantinePurge({ ...purgeInput, now: now - 1 })).toEqual({
      status: "grace",
      purgeAt: now,
      reason: "retention_not_due",
    });
    expect(
      evaluateQuarantinePurge({ ...purgeInput, hasManifest: false }),
    ).toEqual({ status: "missing_manifest" });
    expect(
      evaluateQuarantinePurge({
        ...purgeInput,
        quarantinedAt: now - RETENTION_DEFAULTS.quarantineMs + 1,
        purgeAfter: now - 1000,
      }),
    ).toEqual({
      status: "grace",
      purgeAt: now + 1,
      reason: "quarantine_incomplete",
    });
    expect(evaluateQuarantinePurge(purgeInput)).toEqual({
      status: "purge",
      purgeAt: now,
    });
  });

  it("respects upgradeLocked on either MediaIntent or current LibraryAsset without blocking initial acquisition", async () => {
    // Initial acquisition (no published asset yet) is never blocked by upgradeLocked.
    expect(
      await isUpgradeLocked(createUpgradeLockReader(true, null), "media-1"),
    ).toBe(false);
    // Published asset + unlocked intent/asset allows upgrades.
    expect(
      await isUpgradeLocked(
        createUpgradeLockReader(false, { upgradeLocked: false }),
        "media-1",
      ),
    ).toBe(false);
    // Locked intent or locked asset skips automatic upgrades.
    expect(
      await isUpgradeLocked(
        createUpgradeLockReader(true, { upgradeLocked: false }),
        "media-1",
      ),
    ).toBe(true);
    expect(
      await isUpgradeLocked(
        createUpgradeLockReader(false, { upgradeLocked: true }),
        "media-1",
      ),
    ).toBe(true);
  });
});
