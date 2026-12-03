import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { expect, test, vi } from "vitest";
import { createRenovateStore } from "./store.ts";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("#activities/ops/renovate-delta/s3-cache.ts", () => ({
  createSeaweedS3Client: () => ({
    client: { send: mocks.send },
    bucket: "fixture",
  }),
}));

test("a conflicting ranking write retains the newest unresolved artifact observation", async () => {
  const oldHash = "0".repeat(64);
  const observedHash = "1".repeat(64);
  const snapshot = {
    scannedAt: "2026-12-04T00:00:00.000Z",
    baseSha: "b".repeat(40),
    coverage: "partial" as const,
    warnings: ["offline"],
    candidates: [],
  };
  const prior = {
    ...snapshot,
    scannedAt: "2026-12-03T00:00:00.000Z",
    baseSha: "a".repeat(40),
    candidates: [
      {
        id: "previous",
        name: "Plutonium updater artifact",
        ecosystem: "artifact digest check",
        targets: [
          {
            manager: "artifact-digest-check",
            datasource: null,
            packageName: "Plutonium updater",
            filePath: "packages/glitter-boys-launcher/catalog.json",
            currentValue: `${oldHash} (5 bytes)`,
            targetValue: `${observedHash} (6 bytes)`,
            currentVersion: null,
            targetVersion: null,
            currentDigest: oldHash,
            digest: observedHash,
            updateType: "digest",
          },
        ],
        urgency: "medium",
        effort: "unknown",
        needed: true,
        rationale: "Changed.",
        evidenceUrls: [],
        bake: {
          state: "unknown",
          eligibleAt: null,
          reason: "No release timestamp.",
        },
        blockers: ["Manual."],
      },
    ],
  };
  let reads = 0;
  let puts = 0;
  let persisted: unknown;
  mocks.send.mockImplementation((command: unknown) => {
    if (command instanceof GetObjectCommand) {
      reads++;
      const data = reads === 1 ? { ...prior, candidates: [] } : prior;
      return Promise.resolve({
        ETag: `etag-${String(reads)}`,
        Body: {
          transformToString: () => Promise.resolve(JSON.stringify(data)),
        },
      });
    }
    if (command instanceof PutObjectCommand) {
      puts++;
      if (puts === 1)
        throw new S3ServiceException({
          name: "PreconditionFailed",
          message: "conflict",
          $fault: "client",
          $metadata: { httpStatusCode: 412 },
        });
      expect(command.input.IfMatch).toBe("etag-2");
      if (typeof command.input.Body !== "string")
        throw new TypeError("Expected JSON request body");
      persisted = JSON.parse(command.input.Body);
      return Promise.resolve({ ETag: "etag-3" });
    }
    throw new Error("Unexpected storage command");
  });
  const result = await createRenovateStore().writeRanking(snapshot, {
    status: "unavailable",
    warning: "offline",
    pinned: { sha256: oldHash, bytes: 5 },
  });
  expect(reads).toBe(2);
  expect(result).toEqual(persisted);
  expect(result.baseSha).toBe(snapshot.baseSha);
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]?.rationale).toContain("stale");
  expect(result.candidates[0]?.targets[0]?.digest).toBe(observedHash);
});
