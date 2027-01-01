import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  buildMatchArtifactObjectKey,
  buildPrematchArtifactObjectKey,
} from "#src/artifacts/object-key.ts";
import { defineVersionedCodec } from "#src/codec/versioned.ts";
import { IsoInstantSchema, RiotMatchIdSchema } from "#src/identity/brands.ts";
import { AccountIdSchema } from "#src/identity/database-ids.ts";
import { DiscordGuildIdSchema } from "#src/identity/discord.ts";
import {
  type AssignedPipelineOwner,
  type MatchProcessingReceipt,
  type MatchProcessingState,
  MatchProcessingStateSchema,
  matchProcessingReceiptIdentityKey,
  matchProcessingStateCodec,
  ReceiptKindSchema,
  type ReceiptScope,
} from "#src/match-processing/states.ts";
import {
  claimOwnership,
  promoteArchiveOnlyToFull,
  recordReceipt,
} from "#src/match-processing/transitions.ts";

const SEED = 20_270_105;
const NUM_RUNS = 150;

const MATCH_ID = RiotMatchIdSchema.parse("NA1_5000000001");
const INSTANT_1 = IsoInstantSchema.parse("2026-12-01T12:00:00.000Z");

function formatWithOffset(epochMs: number, offsetMinutes: number): string {
  const shifted = new Date(epochMs + offsetMinutes * 60_000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  const isoBody = shifted.toISOString().slice(0, 19);
  return `${isoBody}${sign}${hh}:${mm}`;
}

type MatchAction =
  | { readonly type: "claim"; readonly claimant: AssignedPipelineOwner }
  | { readonly type: "promote"; readonly promotedAt: typeof INSTANT_1 }
  | { readonly type: "receipt"; readonly receipt: MatchProcessingReceipt };

function applyMatchAction(state: MatchProcessingState, action: MatchAction) {
  switch (action.type) {
    case "claim":
      return claimOwnership({ state, claimant: action.claimant });
    case "promote":
      return promoteArchiveOnlyToFull({
        state,
        promotedAt: action.promotedAt,
      });
    case "receipt":
      return recordReceipt({ state, receipt: action.receipt });
  }
}

function replayMatchAction(state: MatchProcessingState, action: MatchAction) {
  if (action.type === "receipt") {
    return recordReceipt({
      state,
      receipt: {
        ...action.receipt,
        // Even with a fresh wall clock, replay is already-applied.
        recordedAt: IsoInstantSchema.parse("2026-12-31T23:59:59.000Z"),
      },
    });
  }
  return applyMatchAction(state, action);
}

describe("defineVersionedCodec properties", () => {
  const V3Schema = z.strictObject({
    name: z.string(),
    score: z.number().int(),
    versionTag: z.literal("v3"),
  });

  const codec = defineVersionedCodec({
    kind: "test-payload",
    version: 3,
    schema: V3Schema,
    migrations: {
      1: (old: unknown) => {
        const record = z.strictObject({ name: z.string() }).parse(old);
        return { ...record, score: 0 };
      },
      2: (old: unknown) => {
        const record = z
          .strictObject({ name: z.string(), score: z.number().int() })
          .parse(old);
        return { ...record, versionTag: "v3" as const };
      },
    },
  });

  test("serialize -> parse round-trips exactly and multi-step migrations converge to v3", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: -100_000, max: 100_000 }),
        (name, score) => {
          const value = { name, score, versionTag: "v3" as const };
          const serialized = codec.serialize(value);
          expect(serialized).toEqual({
            kind: "test-payload",
            version: 3,
            data: value,
          });
          expect(codec.parse(serialized)).toEqual(value);

          // Migrating v1 -> v3 produces deterministic defaults.
          expect(
            codec.parse({ kind: "test-payload", version: 1, data: { name } }),
          ).toEqual({ name, score: 0, versionTag: "v3" });

          // Migrating v2 -> v3 preserves score.
          expect(
            codec.parse({
              kind: "test-payload",
              version: 2,
              data: { name, score },
            }),
          ).toEqual(value);
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  test("rejects wrong kind, out-of-range versions, and extra envelope keys", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -50, max: 50 }).filter((v) => v < 1 || v > 3),
        fc.string({ minLength: 1 }).filter((k) => k !== "test-payload"),
        (badVersion, badKind) => {
          const validData = { name: "ok", score: 1, versionTag: "v3" };
          expect(() =>
            codec.parse({
              kind: "test-payload",
              version: badVersion,
              data: validData,
            }),
          ).toThrow();
          expect(() =>
            codec.parse({ kind: badKind, version: 3, data: validData }),
          ).toThrow();
          expect(() =>
            codec.parse({
              kind: "test-payload",
              version: 3,
              data: validData,
              extra: true,
            }),
          ).toThrow();
        },
      ),
      { seed: SEED + 1, numRuns: NUM_RUNS },
    );
  });
});

describe("artifact object-key UTC normalization properties", () => {
  const safeToken = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,15}$/);
  const safeExt = fc.stringMatching(/^[a-z0-9]{1,6}$/);

  test("same instant in different ISO timezone offsets yields identical match and prematch keys", () => {
    fc.assert(
      fc.property(
        fc.integer({
          min: Date.UTC(2020, 0, 1),
          max: Date.UTC(2035, 11, 31),
        }),
        fc.integer({ min: -720, max: 840 }),
        safeToken,
        safeExt,
        (rawEpochMs, offsetMinutes, assetName, extension) => {
          // Truncate to whole seconds so offset formatting represents the exact same instant.
          const epochMs = Math.floor(rawEpochMs / 1000) * 1000;
          const utcInstant = IsoInstantSchema.parse(
            new Date(epochMs).toISOString(),
          );
          const offsetInstant = IsoInstantSchema.parse(
            formatWithOffset(epochMs, offsetMinutes),
          );

          const matchKeyUtc = buildMatchArtifactObjectKey({
            matchId: MATCH_ID,
            assetName,
            extension,
            capturedAt: utcInstant,
          });
          const matchKeyOffset = buildMatchArtifactObjectKey({
            matchId: MATCH_ID,
            assetName,
            extension,
            capturedAt: offsetInstant,
          });
          expect(matchKeyOffset).toBe(matchKeyUtc);
          expect(matchKeyUtc).toMatch(
            /^games\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/[^/.]+\.[^/.]+$/u,
          );
          expect(matchKeyUtc).not.toContain("..");

          const prematchKeyUtc = buildPrematchArtifactObjectKey({
            resourceId: "game-12345",
            assetName,
            extension,
            capturedAt: utcInstant,
          });
          const prematchKeyOffset = buildPrematchArtifactObjectKey({
            resourceId: "game-12345",
            assetName,
            extension,
            capturedAt: offsetInstant,
          });
          expect(prematchKeyOffset).toBe(prematchKeyUtc);
          expect(prematchKeyUtc).toMatch(
            /^prematch\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/[^/.]+\.[^/.]+$/u,
          );
        },
      ),
      { seed: SEED + 2, numRuns: NUM_RUNS },
    );
  });
});

describe("match-processing state machine properties", () => {
  const ownerArb: fc.Arbitrary<AssignedPipelineOwner> = fc.constantFrom(
    { kind: "legacy-v1" as const },
    { kind: "temporal-v2" as const },
  );

  const scopeArb: fc.Arbitrary<ReceiptScope> = fc.oneof(
    fc.constant({ kind: "global" as const }),
    fc.constant({
      kind: "guild" as const,
      guildId: DiscordGuildIdSchema.parse("123456789012345678"),
    }),
    fc.integer({ min: 1, max: 5 }).map((n) => ({
      kind: "account" as const,
      accountId: AccountIdSchema.parse(n),
    })),
  );

  const receiptArb: fc.Arbitrary<MatchProcessingReceipt> = fc.record({
    kind: fc
      .constantFrom("report-delivered", "market-settled", "timeline-archived")
      .map((k) => ReceiptKindSchema.parse(k)),
    version: fc.integer({ min: 1, max: 3 }),
    scope: scopeArb,
    recordedAt: fc
      .integer({ min: 0, max: 100_000 })
      .map((offsetSec) =>
        IsoInstantSchema.parse(
          new Date(Date.parse(INSTANT_1) + offsetSec * 1000).toISOString(),
        ),
      ),
  });

  const actionArb: fc.Arbitrary<MatchAction> = fc.oneof(
    ownerArb.map((claimant) => ({ type: "claim" as const, claimant })),
    fc.constant({ type: "promote" as const, promotedAt: INSTANT_1 }),
    receiptArb.map((receipt) => ({ type: "receipt" as const, receipt })),
  );

  test("arbitrary action sequences preserve ownership irreversibility, policy monotonicity, receipt uniqueness, and codec round-trip", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"ARCHIVE_ONLY" | "HISTORY_ONLY" | "FULL">(
          "ARCHIVE_ONLY",
          "HISTORY_ONLY",
          "FULL",
        ),
        fc.array(actionArb, { minLength: 1, maxLength: 30 }),
        (initialPolicy, actions) => {
          let state: MatchProcessingState = {
            matchId: MATCH_ID,
            owner: { kind: "unowned" },
            policy: initialPolicy,
            promotion: null,
            receipts: [],
          };

          for (const action of actions) {
            const prevOwner = state.owner;
            const prevPolicy = state.policy;
            const prevReceiptCount = state.receipts.length;

            const result = applyMatchAction(state, action);
            if (result.outcome === "applied") {
              state = result.next;
              expect(replayMatchAction(state, action)).toEqual({
                outcome: "already-applied",
              });
            }

            if (prevOwner.kind !== "unowned") {
              expect(state.owner).toEqual(prevOwner);
            }
            if (prevPolicy === "FULL" || prevPolicy === "HISTORY_ONLY") {
              expect(state.policy).toBe(prevPolicy);
            }

            expect(state.receipts.length).toBeGreaterThanOrEqual(
              prevReceiptCount,
            );
            const keys = state.receipts.map((r) =>
              matchProcessingReceiptIdentityKey(r),
            );
            expect(new Set(keys).size).toBe(state.receipts.length);
          }

          expect(MatchProcessingStateSchema.parse(state)).toEqual(state);
          expect(
            matchProcessingStateCodec.parse(
              matchProcessingStateCodec.serialize(state),
            ),
          ).toEqual(state);
        },
      ),
      { seed: SEED + 3, numRuns: NUM_RUNS },
    );
  });
});
