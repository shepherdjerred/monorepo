import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { beforeEach, expect, test, vi } from "vitest";
import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createRenovateStore } from "./store.ts";
import {
  PLUTONIUM_UNAVAILABLE_WARNING,
  type ArtifactCheck,
} from "./plutonium-artifact.ts";

const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("#activities/ops/renovate-delta/s3-cache.ts", () => ({
  createSeaweedS3Client: () => ({
    client: { send: mocks.send },
    bucket: "fixture",
  }),
}));
const pin = "0".repeat(64);
const observed = "1".repeat(64);
const target = {
  manager: "artifact-digest-check",
  datasource: null,
  packageName: "Plutonium updater",
  filePath: "packages/glitter-boys-launcher/catalog.json",
  currentValue: `${pin} (5 bytes)`,
  targetValue: `${observed} (6 bytes)`,
  currentVersion: null,
  targetVersion: null,
  currentDigest: pin,
  digest: observed,
  updateType: "digest",
};
const candidate = {
  id: "older",
  name: "Plutonium updater artifact",
  ecosystem: "artifact digest check",
  targets: [target],
  urgency: "medium" as const,
  effort: "unknown" as const,
  needed: true,
  rationale: "Changed.",
  evidenceUrls: [],
  bake: {
    state: "unknown" as const,
    eligibleAt: null,
    reason: "No timestamp.",
  },
  blockers: ["Manual."],
};
const older: RenovateRankingSnapshot = {
  scannedAt: "2026-12-03T00:00:00.000Z",
  baseSha: "a".repeat(40),
  coverage: "complete",
  warnings: [],
  candidates: [candidate],
};
const outage: RenovateRankingSnapshot = {
  ...older,
  scannedAt: "2026-12-04T00:00:00.000Z",
  coverage: "partial",
  warnings: [PLUTONIUM_UNAVAILABLE_WARNING],
  candidates: [],
};
const changed: ArtifactCheck = { status: "changed", candidate };

beforeEach(() => {
  mocks.send.mockReset();
});

function setup(
  current: RenovateRankingSnapshot,
  conflictWith?: RenovateRankingSnapshot,
) {
  let puts = 0;
  let stored: unknown;
  mocks.send.mockImplementation((command: unknown) => {
    if (command instanceof GetObjectCommand) {
      const data = puts === 0 ? current : conflictWith;
      if (data === undefined) throw new Error("Unexpected reread");
      return Promise.resolve({
        ETag: `etag-${String(puts)}`,
        Body: {
          transformToString: () => Promise.resolve(JSON.stringify(data)),
        },
      });
    }
    if (command instanceof PutObjectCommand) {
      puts++;
      if (conflictWith !== undefined)
        throw new S3ServiceException({
          name: "PreconditionFailed",
          message: "conflict",
          $fault: "client",
          $metadata: { httpStatusCode: 412 },
        });
      if (typeof command.input.Body !== "string")
        throw new TypeError("Expected JSON body");
      stored = JSON.parse(command.input.Body);
      return Promise.resolve({ ETag: "updated" });
    }
    throw new Error("Unexpected command");
  });
  return { stored: () => stored, puts: () => puts };
}

test("late same-base changed observation survives a newer unavailable scan", async () => {
  const state = setup(outage);
  const result = await createRenovateStore().writeRanking(older, changed);
  expect(state.puts()).toBe(1);
  expect(state.stored()).toEqual(result);
  expect(result.scannedAt).toBe(outage.scannedAt);
  expect(result.baseSha).toBe(outage.baseSha);
  expect(result.warnings).toEqual(outage.warnings);
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]?.rationale).toContain("stale");
  expect(result.candidates[0]?.targets[0]?.digest).toBe(observed);
});

test.each([
  ["different checkout", { ...outage, baseSha: "b".repeat(40) }, changed],
  [
    "newer matching result",
    { ...outage, coverage: "complete", warnings: [] },
    changed,
  ],
  [
    "newer successful result with unrelated partial coverage",
    { ...outage, warnings: ["unrelated"] },
    changed,
  ],
  [
    "already retained reminder",
    { ...outage, candidates: [candidate] },
    changed,
  ],
  ["late matching result", outage, { status: "matched" }],
] as const)("does not overwrite %s", async (_name, current, artifact) => {
  const currentSnapshot: RenovateRankingSnapshot = {
    ...current,
    warnings: [...current.warnings],
    candidates: [...current.candidates],
  };
  const state = setup(currentSnapshot);
  const result = await createRenovateStore().writeRanking(older, artifact);
  expect(state.puts()).toBe(0);
  expect(result).toEqual(currentSnapshot);
});

test("a newer successful scan wins an ETag conflict during late carry-forward", async () => {
  const success = {
    ...outage,
    scannedAt: "2026-12-05T00:00:00.000Z",
    coverage: "complete" as const,
    warnings: [],
  };
  const state = setup(outage, success);
  const result = await createRenovateStore().writeRanking(older, changed);
  expect(state.puts()).toBe(1);
  expect(result).toEqual(success);
});
