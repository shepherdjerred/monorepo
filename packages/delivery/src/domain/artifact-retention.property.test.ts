import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  RETENTION_MINIMUM_AGE_DAYS,
  RETENTION_REASONS,
  RETENTION_URI_PREFIX,
  type EvaluateArtifactRetention,
  type RetentionObject,
  type RetentionReason,
} from "#shared/artifact-retention-contract.ts";
import {
  decideArtifactRetention,
  type ArchiveReference,
} from "./artifact-retention.ts";
import { ciStage, woodpeckerStatus } from "./ci-stage-classification.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";

const SEED = 20_270_102;
const NUM_RUNS = 150;
const DAY_MS = 86_400_000;
const EVALUATED_AT = new Date("2026-12-24T00:00:00.000Z");

const hexDigest = (id: number) => id.toString(16).padStart(64, "0");

const validPrefixArb = fc.constantFrom(
  "sites/wiki",
  "sites/sjer-red",
  "tofu",
  "trmnl-plugins",
  "npm",
  "sources",
);

const entryArb = fc.record({
  id: fc.integer({ min: 1, max: 50_000 }),
  prefix: validPrefixArb,
  ageDays: fc.integer({ min: 0, max: 90 }),
  size: fc.integer({ min: 0, max: 50_000_000 }),
  registered: fc.boolean(),
  reasons: fc.subarray([...RETENTION_REASONS]),
});

type GeneratedEntry = {
  id: number;
  prefix: string;
  ageDays: number;
  size: number;
  registered: boolean;
  reasons: RetentionReason[];
};

function buildFixture(entries: readonly GeneratedEntry[]): {
  objects: RetentionObject[];
  references: ArchiveReference[];
} {
  // Deduplicate by id so keys are unique in the valid-listing fixture.
  const seen = new Set<number>();
  const unique: GeneratedEntry[] = [];
  for (const entry of entries) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      unique.push(entry);
    }
  }

  const objects: RetentionObject[] = [];
  const references: ArchiveReference[] = [];
  for (const entry of unique) {
    const digest = hexDigest(entry.id);
    const ext = entry.prefix.startsWith("sites/") ? "tar.zst" : "tar.gz";
    const key = `${entry.prefix}/${digest}.${ext}`;
    const lastModified = new Date(
      EVALUATED_AT.getTime() - entry.ageDays * DAY_MS,
    ).toISOString();

    objects.push({ key, size: entry.size, lastModified });
    if (entry.registered) {
      references.push({
        uri: `${RETENTION_URI_PREFIX}${key}`,
        digests: [`sha256:${digest}`],
        stores: ["delivery-artifacts"],
        registeredAt: new Date(EVALUATED_AT.getTime() - entry.ageDays * DAY_MS),
        reasons: entry.reasons,
      });
    }
  }
  return { objects, references };
}

describe("decideArtifactRetention properties", () => {
  test("never marks protected or too-young objects as candidates, and conserves total counts and bytes", () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 0, maxLength: 25 }),
        fc.constantFrom<"inventory" | "recheck">("inventory", "recheck"),
        (entries, scope) => {
          const { objects, references } = buildFixture(entries);
          const request: EvaluateArtifactRetention =
            scope === "inventory"
              ? {
                  scope,
                  listingStartedAt: EVALUATED_AT.toISOString(),
                  objects,
                }
              : { scope, objects };

          const decision = decideArtifactRetention({
            request,
            references,
            evaluatedAt: EVALUATED_AT,
            rollbackWindowDays: 14,
          });

          expect(decision.blocked).toEqual([]);

          // Conservation law: totals sum to exact object count and byte sum.
          const totalObjects = decision.totals.reduce(
            (sum, row) => sum + row.objects,
            0,
          );
          const totalBytes = decision.totals.reduce(
            (sum, row) => sum + row.bytes,
            0,
          );
          expect(totalObjects).toBe(objects.length);
          expect(totalBytes).toBe(
            objects.reduce((sum, obj) => sum + obj.size, 0),
          );

          // Candidate safety: never referenced with a retention reason and strictly past minimum age.
          const refByKey = new Map(
            references.map((ref) => [
              ref.uri.slice(RETENTION_URI_PREFIX.length),
              ref,
            ]),
          );
          const youngestDeletable =
            EVALUATED_AT.getTime() - RETENTION_MINIMUM_AGE_DAYS * DAY_MS;

          for (const candidate of decision.candidates) {
            expect(Date.parse(candidate.lastModified)).toBeLessThan(
              youngestDeletable,
            );
            const ref = refByKey.get(candidate.key);
            expect(ref?.reasons ?? []).toEqual([]);
          }

          // Deterministic sort order: oldest first, then lexicographical key.
          for (let i = 1; i < decision.candidates.length; i++) {
            const prev = decision.candidates[i - 1];
            const curr = decision.candidates[i];
            if (prev === undefined || curr === undefined) continue;
            const timeDiff =
              Date.parse(prev.lastModified) - Date.parse(curr.lastModified);
            expect(
              timeDiff < 0 ||
                (timeDiff === 0 && prev.key.localeCompare(curr.key) <= 0),
            ).toBe(true);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("fail-closed: any blocker (missing config, duplicate key, or unknown key) forces candidates to []", () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 1, maxLength: 15 }),
        fc.constantFrom<
          "missing-config" | "unknown-key" | "duplicate-key" | "bad-digest"
        >("missing-config", "unknown-key", "duplicate-key", "bad-digest"),
        (entries, blockerKind) => {
          const { objects, references } = buildFixture(entries);
          const mutatedObjects = [...objects];
          const mutatedRefs = [...references];
          let rollbackWindowDays: number | undefined = 14;

          switch (blockerKind) {
            case "missing-config":
              rollbackWindowDays = undefined;
              break;
            case "unknown-key":
              mutatedObjects.push({
                key: "unknown-prefix/not-a-digest.bin",
                size: 42,
                lastModified: new Date(
                  EVALUATED_AT.getTime() - 60 * DAY_MS,
                ).toISOString(),
              });
              break;
            case "duplicate-key":
              if (mutatedObjects[0] !== undefined) {
                mutatedObjects.push(mutatedObjects[0]);
              }
              break;
            case "bad-digest":
              mutatedRefs.push({
                uri: `${RETENTION_URI_PREFIX}tofu/${hexDigest(999_999)}.tar.gz`,
                digests: [`sha256:${hexDigest(1)}`],
                stores: ["delivery-artifacts"],
                registeredAt: new Date(EVALUATED_AT.getTime() - 60 * DAY_MS),
                reasons: [],
              });
              break;
          }

          const decision = decideArtifactRetention({
            request: { scope: "recheck", objects: mutatedObjects },
            references: mutatedRefs,
            evaluatedAt: EVALUATED_AT,
            rollbackWindowDays,
          });

          expect(decision.blocked.length).toBeGreaterThan(0);
          expect(decision.candidates).toEqual([]);
        },
      ),
      { seed: SEED + 1, numRuns: NUM_RUNS },
    );
  });

  test("permutation invariance: reversing objects and references yields identical candidates and totals", () => {
    fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 0, maxLength: 20 }),
        (entries) => {
          const { objects, references } = buildFixture(entries);
          const forward = decideArtifactRetention({
            request: { scope: "recheck", objects },
            references,
            evaluatedAt: EVALUATED_AT,
            rollbackWindowDays: 14,
          });
          const reversed = decideArtifactRetention({
            request: { scope: "recheck", objects: objects.toReversed() },
            references: references.toReversed(),
            evaluatedAt: EVALUATED_AT,
            rollbackWindowDays: 14,
          });
          expect(reversed.candidates).toEqual(forward.candidates);
          expect(reversed.totals).toEqual(forward.totals);
          expect(reversed.blocked).toEqual(forward.blocked);
        },
      ),
      { seed: SEED + 2, numRuns: NUM_RUNS },
    );
  });
});

describe("deliveryOperationId and CI classification properties", () => {
  const UUID_V4_VARIANT8 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/u;

  test("deliveryOperationId is deterministic, UUID-shaped, and collision-free on distinct inputs", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const idA1 = deliveryOperationId(a);
        const idA2 = deliveryOperationId(a);
        const idB = deliveryOperationId(b);

        expect(idA1).toBe(idA2);
        expect(UUID_V4_VARIANT8.test(idA1)).toBe(true);
        if (a !== b) {
          expect(idA1).not.toBe(idB);
        }
      }),
      { seed: SEED + 3, numRuns: NUM_RUNS },
    );
  });

  test("ciStage is total over arbitrary workflow strings and woodpeckerStatus rejects unknown states", () => {
    const validStages = new Set(["build", "test", "publish", "other"]);
    const knownStates = new Set([
      "success",
      "failure",
      "error",
      "killed",
      "running",
      "created",
      "pending",
      "blocked",
      "declined",
      "canceled",
      "skipped",
    ]);

    fc.assert(
      fc.property(fc.string(), (input) => {
        expect(validStages.has(ciStage(input))).toBe(true);
        if (!knownStates.has(input)) {
          expect(() => woodpeckerStatus(input)).toThrow();
        }
      }),
      { seed: SEED + 4, numRuns: NUM_RUNS },
    );
  });
});
