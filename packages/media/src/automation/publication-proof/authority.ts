import { readRuntimeProof } from "#infrastructure/handoff/runtime-proof.ts";
import { MAX_STORAGE_AUTHORITY_LIFETIME_MS } from "#integrations/legacy-observer/config.ts";
import { z } from "zod";
import { FileGuardError, type Transaction } from "#automation/files/types.ts";
import { storedFilePath } from "#automation/files/paths/locations.ts";
import {
  PLEX_EXCLUSION_PROOF_REQUIRED,
  requirePlexExclusionDatabaseProof,
} from "#automation/plex-exclusion/proof.ts";
import {
  assertPublicationActive,
  publicationDeadline,
  type PublicationContext,
} from "./invocation.ts";

/** Actual trusted deadlines are captured under existing authority locks; final syscall checks are synchronous. */
export async function publicationAuthorityGuard(
  tx: Transaction,
  context: PublicationContext,
  input: { libraryKind: "movies" | "tv"; recoveryEpoch: number },
): Promise<() => void> {
  const authority = await publicationAuthorityDeadline(tx, context, input);
  return authority.assertActive;
}

/** Same authority capture, with its trusted minimum available to deferred commit fencing. */
export async function publicationAuthorityDeadline(
  tx: Transaction,
  context: PublicationContext,
  input: { libraryKind: "movies" | "tv"; recoveryEpoch: number },
): Promise<{ assertActive: () => void; expiresAtMs: number }> {
  assertPublicationActive(context);
  const lease = await readRuntimeProof(tx, context.libraryManagement?.budget);
  const rootPath = `/data/${input.libraryKind}`;
  await tx.$queryRaw`SELECT "rootPath" FROM "MediaStorageAuthority" WHERE "rootPath"=${rootPath} FOR SHARE`;
  const storage = await tx.mediaStorageAuthority.findUnique({
    where: { rootPath },
  });
  const timestamp = Date.now();
  if (
    storage?.revokedAt !== null ||
    storage.recoveryEpoch !== input.recoveryEpoch ||
    storage.observedAt.getTime() > timestamp ||
    storage.expiresAt.getTime() <= timestamp ||
    storage.expiresAt.getTime() - storage.observedAt.getTime() >
      MAX_STORAGE_AUTHORITY_LIFETIME_MS ||
    lease.revokedAt !== null ||
    lease.recoveryEpoch !== input.recoveryEpoch ||
    lease.observedAt.getTime() > timestamp ||
    lease.expiresAt.getTime() <= timestamp
  )
    throw new FileGuardError("publication_storage_authority_expired");
  const deadlines = [lease.expiresAt.getTime(), storage.expiresAt.getTime()];
  const roots = context.roots[input.libraryKind];
  await context.verifyStorageAuthority(roots);
  if (roots.controlPolicy === "plex-excluded") {
    const proof = await requirePlexExclusionDatabaseProof(tx, {
      library: storedFilePath(context, input.libraryKind, "library", ""),
      control: storedFilePath(context, input.libraryKind, "control", ""),
    });
    const evidence = z
      .object({ topologyCheckedAt: z.iso.datetime() })
      .parse(proof.evidence);
    const exclusionExpiresAtMs =
      Date.parse(evidence.topologyCheckedAt) + 900_000;
    if (exclusionExpiresAtMs <= Date.now())
      throw new FileGuardError(PLEX_EXCLUSION_PROOF_REQUIRED);
    deadlines.push(exclusionExpiresAtMs);
  }
  const deadline = publicationDeadline(
    context.execution,
    Math.min(...deadlines),
  );
  const assertActive = () => {
    assertPublicationActive(context);
    deadline.assertActive();
  };
  assertActive();
  return { assertActive, expiresAtMs: deadline.expiresAtMs };
}
