import { afterAll, beforeAll, expect, vi } from "vitest";
import { rm } from "node:fs/promises";
import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type { PlexBindingFreshness } from "#shared/plex-binding/contract.ts";
import {
  NativePlexObservationSchema,
  type NativePlexObservation,
} from "#shared/plex-binding/native.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { nativeCompensationFixture } from "#automation/native-compensation/test-fixture.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { readNativePlexCanonicalTargets } from "#infrastructure/plex-binding/canonical.ts";
import { loadNativePlexReviewParent } from "./native-parent.ts";
import { plexBindingFreshness } from "#infrastructure/plex-binding/freshness.ts";
import {
  assertNativeCompensationCatalog,
  nativeCompensationCatalogExpected,
} from "./native-catalog.ts";

export function derivePhaseProofFreshness(
  observed: { wall: number; monotonic: number },
  initial: PlexBindingFreshness,
  proof: { ref: unknown; expiresAtMs: number },
) {
  return plexBindingFreshness({
    observed,
    expiresAtMs: proof.expiresAtMs,
    guards: [initial],
  });
}

export function nativeCatalogObservationHarness(options: {
  fileFactory: (
    db: Database,
  ) => NonNullable<
    NonNullable<Parameters<typeof nativeCompensationFixture>[2]>["fileFactory"]
  >;
  section: { sectionId: string; sectionType: "movie" | "show" };
  buildItems: (
    entry: ReturnType<typeof nativeCompensationCatalogExpected>[number],
  ) => unknown[];
}) {
  const harness = automationTestHarness();
  let directory: string | undefined;
  let rawScope: unknown;
  let observation: NativePlexObservation | undefined;
  beforeAll(async () => {
    const db = harness.database();
    const fixture = await nativeCompensationFixture(
      db,
      harness.context().cipher,
      { fileFactory: options.fileFactory(db) },
    );
    directory = fixture.file.directory;
    const parent = await loadNativePlexReviewParent(db, fixture.input);
    rawScope = parent.rawScope;
    const targets = await readNativePlexCanonicalTargets(
      db,
      parent.parent.scope,
    );
    const entries = nativeCompensationCatalogExpected({
      rawScope,
      scopeHash: parent.proofParent.scopeHash,
      canonicalTargets: targets,
      access: [{ serverMachineId: "server", ...options.section }],
    });
    const start = Date.now();
    observation = NativePlexObservationSchema.parse({
      purpose: "native_review",
      parent: parent.proofParent,
      present: [],
      absent: [],
      compensationCatalog: entries.map((entry) => ({
        ...entry,
        items: options.buildItems(entry),
      })),
      verification: {
        startedAt: new Date(start).toISOString(),
        completedAt: new Date(start + 1).toISOString(),
        expiresAt: new Date(start + 60_000).toISOString(),
        sections: [options.section],
        passes: [
          {
            itemCount: targets.length,
            inventoryHash: identityHash(entries),
            selectedHash: identityHash(targets),
          },
          {
            itemCount: targets.length,
            inventoryHash: identityHash(entries),
            selectedHash: identityHash(targets),
          },
        ],
      },
    });
  });
  afterAll(async () => {
    if (directory !== undefined)
      await rm(directory, { recursive: true, force: true });
  });
  const getObservation = () => {
    if (observation === undefined)
      throw new Error("Native catalog observation not initialized");
    return observation;
  };
  return {
    rawScope: () => rawScope,
    observation: getObservation,
    assertProof: (value: NativePlexObservation) => {
      assertNativeCompensationCatalog({
        rawScope,
        scopeHash: getObservation().parent.scopeHash,
        observation: value,
      });
    },
  };
}

export async function assertStaleObservationAndExpiry(
  freshness: PlexBindingFreshness,
  loadPhase: () => Promise<unknown>,
) {
  await expect(loadPhase()).rejects.toMatchObject({ reason: "scope_changed" });
  const clock = vi.spyOn(Date, "now").mockReturnValue(freshness.expiresAtMs);
  try {
    await expect(loadPhase()).rejects.toMatchObject({
      reason: "verification_expired",
    });
  } finally {
    clock.mockRestore();
  }
}

// This is an independent model-relation inventory, not the production charge
// constants. JSON columns deliberately never appear here. A new include fails.
const relations: Record<string, Readonly<Record<string, string>>> = {
  NativeRecoveryReceipt: { plan: "NativeRecoveryPlan" },
  NativeRecoveryPlan: {},
  NativePlexProofBatch: {
    plan: "NativeRecoveryPlan",
    operation: "Operation",
    networkObservation: "NativeRecoveryObservation",
    plexObservation: "NativeRecoveryObservation",
  },
  NativeRecoveryObservation: {},
  Operation: {},
  MediaPublicationTransition: {},
  AcquisitionAttempt: {},
  NativePublicationCompensationContinuation: {
    receipt: "NativeRecoveryReceipt",
    transition: "MediaPublicationTransition",
  },
  NativeArchiveCleanupContinuation: { receipt: "NativeRecoveryReceipt" },
};

export function returnedProofModels(
  model: string,
  args: unknown,
  result: unknown,
): number {
  const graph = relations[model];
  if (graph === undefined) throw new Error("Unknown audited proof model");
  const query = z
    .object({ include: z.record(z.string(), z.unknown()).optional() })
    .parse(args);
  const includes = Object.entries(query.include ?? {}).filter(
    ([, value]) => value !== false,
  );
  for (const [name] of includes)
    if (graph[name] === undefined)
      throw new Error(`Unknown proof relation ${model}.${name}`);
  if (result === null) return 0;
  const rows = Array.isArray(result) ? result : [result];
  let count = 0;
  for (const raw of rows) {
    const row = z.record(z.string(), z.unknown()).parse(raw);
    count++;
    for (const [name, nested] of includes) {
      const child = graph[name];
      if (child === undefined || row[name] === undefined)
        throw new Error("Audited proof relation was not returned");
      count += returnedProofModels(
        child,
        nested === true ? {} : nested,
        row[name],
      );
    }
  }
  return count;
}

/** Spies retain their default implementation: these are actual DB results. */
export function proofQueryAudit(tx: Prisma.TransactionClient) {
  const receipt = vi.spyOn(tx.nativeRecoveryReceipt, "findUniqueOrThrow");
  const batch = vi.spyOn(tx.nativePlexProofBatch, "findUniqueOrThrow");
  const plan = vi.spyOn(tx.nativeRecoveryPlan, "findUniqueOrThrow");
  const transition = vi.spyOn(tx.mediaPublicationTransition, "findUnique");
  const attempt = vi.spyOn(tx.acquisitionAttempt, "findUniqueOrThrow");
  const transitionExact = vi.spyOn(
    tx.mediaPublicationTransition,
    "findUniqueOrThrow",
  );
  const operation = vi.spyOn(tx.operation, "findUniqueOrThrow");
  const compensation = vi.spyOn(
    tx.nativePublicationCompensationContinuation,
    "findUniqueOrThrow",
  );
  const overlaps = vi.spyOn(
    tx.nativePublicationCompensationContinuation,
    "findMany",
  );
  const archive = vi.spyOn(
    tx.nativeArchiveCleanupContinuation,
    "findUniqueOrThrow",
  );
  const reads: {
    model: string;
    calls: () => readonly (readonly unknown[])[];
    results: () => readonly { type: string; value: unknown }[];
  }[] = [
    {
      model: "MediaPublicationTransition",
      calls: () => transitionExact.mock.calls,
      results: () => transitionExact.mock.results,
    },
    {
      model: "Operation",
      calls: () => operation.mock.calls,
      results: () => operation.mock.results,
    },
    {
      model: "NativePublicationCompensationContinuation",
      calls: () => compensation.mock.calls,
      results: () => compensation.mock.results,
    },
    {
      model: "NativePublicationCompensationContinuation",
      calls: () => overlaps.mock.calls,
      results: () => overlaps.mock.results,
    },
    {
      model: "NativeArchiveCleanupContinuation",
      calls: () => archive.mock.calls,
      results: () => archive.mock.results,
    },
    {
      model: "NativeRecoveryReceipt",
      calls: () => receipt.mock.calls,
      results: () => receipt.mock.results,
    },
    {
      model: "NativePlexProofBatch",
      calls: () => batch.mock.calls,
      results: () => batch.mock.results,
    },
    {
      model: "NativeRecoveryPlan",
      calls: () => plan.mock.calls,
      results: () => plan.mock.results,
    },
    {
      model: "MediaPublicationTransition",
      calls: () => transition.mock.calls,
      results: () => transition.mock.results,
    },
    {
      model: "AcquisitionAttempt",
      calls: () => attempt.mock.calls,
      results: () => attempt.mock.results,
    },
  ];
  return {
    async returned() {
      let count = 0;
      for (const read of reads)
        for (const [index, call] of read.calls().entries()) {
          const result = read.results()[index];
          if (result?.type !== "return")
            throw new Error("Proof query did not return a result");
          count += returnedProofModels(read.model, call[0], await result.value);
        }
      return count;
    },
    restore() {
      receipt.mockRestore();
      batch.mockRestore();
      plan.mockRestore();
      transition.mockRestore();
      attempt.mockRestore();
      transitionExact.mockRestore();
      operation.mockRestore();
      compensation.mockRestore();
      overlaps.mockRestore();
      archive.mockRestore();
    },
  };
}
