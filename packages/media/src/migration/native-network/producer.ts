import { z } from "zod";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { NativeRecoveryNetworkEvidenceSchema } from "#shared/native-recovery.ts";
import { NativePublishedScopeSchema } from "#shared/native-recovery/lifecycle.ts";
import { CanonicalMountEvidenceSchema } from "#shared/canonical-storage.ts";
import { QuiescenceEvidenceSchema } from "#shared/legacy-observer.ts";
import {
  lockNativeScope,
  assertNativeSnapshot,
} from "#infrastructure/native-recovery/guards.ts";
import { assertNativeStorageRoots } from "#infrastructure/native-recovery/storage-provenance.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import type { HandoffNetworkContext } from "#migration/handoff-network/context.ts";
import { observePlex } from "#migration/handoff-network/plex.ts";
import { observeNativeTorrents } from "./torrents.ts";
import { assertCanonicalIdentity, assertWritersQuiescent } from "./evidence.ts";

export type NativeRecoveryObserverContext = Pick<
  HandoffNetworkContext,
  | "db"
  | "plex"
  | "qbittorrent"
  | "observer"
  | "permittedSections"
  | "expectedServerMachineId"
>;

type NetworkTransaction = Parameters<
  Parameters<NativeRecoveryObserverContext["db"]["$transaction"]>[0]
>[0];

type NetworkScopeBase = {
  storageRoots: Parameters<typeof assertNativeStorageRoots>[1];
  torrents: Parameters<typeof observeNativeTorrents>[0]["torrents"];
};

export function createNativeNetworkObserver<
  Context extends NativeRecoveryObserverContext,
  Scope extends NetworkScopeBase,
  Plex,
>(
  context: Context,
  options: {
    parseScope: (raw: unknown) => Scope;
    assertSnapshot: (
      db: Context["db"] | NetworkTransaction,
      planId: string,
      scope: Scope,
      budget: PublicationAuthorityReadBudget,
    ) => Promise<{ plan: { state: string } }>;
    lockScope: (tx: NetworkTransaction, scope: Scope) => Promise<unknown>;
    observePlex: (
      context: Context,
      scope: Scope,
      signal: AbortSignal,
    ) => Promise<Plex>;
    parseEvidence: (input: {
      planId: string;
      recoveryEpoch: number;
      capturedAt: string;
      expiresAt: string;
      quiescence: ReturnType<typeof QuiescenceEvidenceSchema.parse>;
      mounts: ReturnType<typeof CanonicalMountEvidenceSchema.parse>;
      plex: Plex;
      torrents: Awaited<ReturnType<typeof observeNativeTorrents>>;
    }) => unknown;
    inapplicableMessage: string;
  },
) {
  return async (
    planId: string,
    budget = new PublicationAuthorityReadBudget(),
  ) => {
    const signal = AbortSignal.timeout(60_000);
    const capturedAt = new Date();
    const plan = await context.db.nativeRecoveryPlan.findUniqueOrThrow({
      where: { id: planId },
    });
    const scope = options.parseScope(plan.scope);
    await options.assertSnapshot(context.db, planId, scope, budget);
    const roots = await assertNativeStorageRoots(
      context.db,
      scope.storageRoots,
      budget,
    );
    const quiescence = QuiescenceEvidenceSchema.parse(
      await context.observer.observe(signal),
    );
    assertWritersQuiescent(quiescence);
    const mounts = CanonicalMountEvidenceSchema.parse(
      await context.observer.observeCanonicalMounts(signal),
    );
    assertCanonicalIdentity(mounts, roots);
    const [plex, torrents] = await Promise.all([
      options.observePlex(context, scope, signal),
      observeNativeTorrents({
        torrents: scope.torrents,
        qbittorrent: context.qbittorrent,
        signal,
      }),
    ]);
    signal.throwIfAborted();
    const expiresAt = new Date(
      Math.min(
        Date.parse(quiescence.expiresAt),
        Date.parse(mounts.expiresAt),
        capturedAt.getTime() + 90_000,
      ),
    );
    const evidence = options.parseEvidence({
      planId,
      recoveryEpoch: plan.recoveryEpoch,
      capturedAt: capturedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      quiescence,
      mounts,
      plex,
      torrents,
    });
    const serialized = z.record(z.string(), z.json()).parse(evidence);
    const evidenceHash = snapshotHash(serialized);
    return context.db.$transaction(async (tx) => {
      await options.lockScope(tx, scope);
      await tx.$queryRaw`SELECT id FROM "NativeRecoveryPlan" WHERE id = ${planId} FOR SHARE`;
      const current = await options.assertSnapshot(tx, planId, scope, budget);
      if (
        !["preparing", "awaiting_review", "applying"].includes(
          current.plan.state,
        ) ||
        expiresAt.getTime() <= Date.now()
      )
        throw new Error(options.inapplicableMessage);
      assertWritersQuiescent(quiescence);
      assertCanonicalIdentity(
        mounts,
        await assertNativeStorageRoots(tx, scope.storageRoots, budget),
      );
      const observation = await tx.nativeRecoveryObservation.create({
        data: {
          planId,
          kind: "network",
          evidenceHash,
          evidence: serialized,
          observedAt: capturedAt,
          expiresAt,
        },
      });
      return {
        observationId: observation.id,
        evidenceHash,
        expiresAt: expiresAt.toISOString(),
      };
    });
  };
}

/** Consumes only stored reviewed scope; external APIs are GET-only and writes are immutable observations. */
export function createNativeRecoveryObserver(
  context: NativeRecoveryObserverContext,
) {
  return createNativeNetworkObserver(context, {
    parseScope: (raw) => NativePublishedScopeSchema.parse(raw),
    assertSnapshot: assertNativeSnapshot,
    lockScope: lockNativeScope,
    observePlex: (ctx, scope, signal) =>
      observePlex(
        ctx,
        { media: scope.media, scope: { files: scope.files } },
        signal,
      ),
    parseEvidence: (input) =>
      NativeRecoveryNetworkEvidenceSchema.parse({
        schemaVersion: 1,
        ...input,
      }),
    inapplicableMessage: "Native recovery observation is no longer applicable",
  });
}
