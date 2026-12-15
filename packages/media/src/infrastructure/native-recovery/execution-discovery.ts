import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { plexBindingFreshness } from "#infrastructure/plex-binding/freshness.ts";

type DiscoveryPhaseShape = {
  budget: PublicationAuthorityReadBudget;
  activity: unknown;
  operation: { userId: string | null; payload: unknown };
  plex: { ref: unknown; expiresAtMs: number } | null;
};

type DiscoveryShape = {
  observed: PlexBindingExecution["observed"];
  expiresAtMs: number;
  activity: unknown;
  actorId: string | null;
  commandHash: string;
  ref: unknown;
};

export function assertExecutionDiscoveryPhaseMatch(
  phase: DiscoveryPhaseShape,
  discovery: DiscoveryShape,
  input: {
    execution: PlexBindingExecution;
    budget: PublicationAuthorityReadBudget;
    extraMismatch: boolean;
    message: string;
  },
): void {
  const { execution, budget, extraMismatch, message } = input;
  plexBindingFreshness({
    observed: execution.observed,
    expiresAtMs: Math.min(execution.expiresAtMs, discovery.expiresAtMs),
    guards: [execution],
  }).assertActive();
  if (
    extraMismatch ||
    phase.budget !== budget ||
    phase.operation.userId !== discovery.actorId ||
    phase.plex === null ||
    phase.plex.expiresAtMs > discovery.expiresAtMs ||
    discovery.expiresAtMs >
      Math.min(execution.expiresAtMs, execution.observed.wall + 60_000) ||
    identityHash(discovery.observed) !== identityHash(execution.observed) ||
    identityHash(phase.activity) !== identityHash(discovery.activity) ||
    identityHash(phase.operation.payload) !== discovery.commandHash ||
    identityHash(phase.plex.ref) !== identityHash(discovery.ref)
  )
    throw new Error(message);
}

type DiscoveryMeasurementEntry = {
  descriptor: unknown;
  execution: unknown;
  locator: { executionHash: string | null; version: number } & Record<
    string,
    unknown
  >;
};

export function assertDiscoveryExecutionReadback(input: {
  discovery: unknown;
  originalHash: string;
  before: DiscoveryMeasurementEntry;
  after: DiscoveryMeasurementEntry;
  execution: unknown;
  firstWritePatch?: Record<string, unknown>;
  message: string;
}): void {
  const { discovery, originalHash, before, after, execution } = input;
  const executionHash = identityHash(execution);
  if (
    identityHash(discovery) !== originalHash ||
    identityHash(before.descriptor) !== identityHash(after.descriptor) ||
    after.locator.executionHash !== executionHash ||
    identityHash(after.locator) !==
      identityHash(
        before.execution === null
          ? {
              ...before.locator,
              executionHash,
              version: before.locator.version + 1,
              ...input.firstWritePatch,
            }
          : before.locator,
      )
  )
    throw new Error(input.message);
}
