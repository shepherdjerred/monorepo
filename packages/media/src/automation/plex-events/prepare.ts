import { z } from "zod";
import type { MediaAutomationContext } from "#automation/context.ts";
import { serializable } from "#automation/store.ts";
import type {
  ObserveWatchHint,
  PlexExecution,
} from "#shared/plex-events/contract.ts";
import { runtimeAuthority } from "#infrastructure/runtime/authority.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import {
  lockWatchAuthority,
  watchScope,
  type WatchAuthority,
  type WatchParticipant,
  type WatchObservationOptions,
} from "./authority.ts";
import { watchAwait } from "./execution.ts";

const CredentialSchema = z.object({ serverToken: z.string().min(1) });
export type PreparedWatchBatch = {
  mediaId: string;
  revision: bigint;
  startedAt: Date;
  authority: WatchAuthority;
  readers: {
    userId: string;
    serverToken: string | null;
    verifyAccess: boolean;
    mappingExpiresAtMs: number | null;
  }[];
  expectedHint?: ObserveWatchHint;
};

function requesterMappingVerifiedAt(
  user: WatchParticipant,
  scope: {
    serverMachineId: string | undefined;
    sectionId: string;
    kind: string;
    now: Date;
  },
): Date | null {
  const mapping = user.plexIdentity;
  if (
    mapping === null ||
    scope.serverMachineId === undefined ||
    mapping.serverMachineId !== scope.serverMachineId ||
    mapping.verifiedAt === null ||
    mapping.verifiedAt.getTime() > scope.now.getTime()
  )
    return null;
  const mediaKind = scope.kind === "movie" ? "movie" : "series";
  if (
    !mapping.permittedMediaKinds.includes(mediaKind) ||
    !mapping.permittedSectionIds.includes(scope.sectionId)
  )
    return null;
  return mapping.verifiedAt;
}

function reader(
  context: MediaAutomationContext,
  user: WatchParticipant,
  authority: WatchAuthority,
  input: { sections: { movie: string; series: string }; now: Date },
) {
  const { sections, now } = input;
  const credential = user.credentials[0];
  const expectedSection =
    authority.media.kind === "movie" ? sections.movie : sections.series;
  const verifiedAt = requesterMappingVerifiedAt(user, {
    serverMachineId: context.serverMachineId,
    sectionId: expectedSection,
    kind: authority.media.kind,
    now,
  });
  if (
    credential === undefined ||
    verifiedAt === null ||
    authority.identity.plexRatingKey === undefined ||
    authority.identity.plexSectionId !== expectedSection
  )
    return {
      userId: user.id,
      serverToken: null,
      verifyAccess: false,
      mappingExpiresAtMs: null,
    };
  const token = CredentialSchema.parse(
    JSON.parse(
      context.cipher.decrypt(
        credential.ciphertext,
        `plex:${user.plexAccountId}`,
      ),
    ),
  );
  return {
    userId: user.id,
    serverToken: token.serverToken,
    verifyAccess: now.getTime() - verifiedAt.getTime() > 300_000,
    mappingExpiresAtMs: verifiedAt.getTime() + 300_000,
  };
}

export async function prepareWatchBatch(
  context: MediaAutomationContext,
  mediaId: string,
  options: WatchObservationOptions,
  execution: PlexExecution,
): Promise<PreparedWatchBatch | null> {
  const startedAt = new Date();
  execution.signal.throwIfAborted();
  const scope = await watchScope(context, mediaId, options, execution);
  return await serializable(context.db, async (tx) => {
    const authority = await lockWatchAuthority(tx, scope, execution);
    if (authority?.binding == null || !authority.hintCurrent) return null;
    const runtime = await runtimeAuthority(tx);
    if (!runtime.active || runtime.epoch !== authority.runtime.recoveryEpoch)
      throw new PlexBindingProtection("ownership_changed");
    const fence = await watchAwait(
      execution,
      tx.watchObservationFence.upsert({
        where: {
          mediaId_edition: { mediaId, edition: "default" },
        },
        create: {
          mediaId,
          edition: "default",
          issuedRevision: 1n,
        },
        update: { issuedRevision: { increment: 1 } },
      }),
    );
    const readers = authority.participants.map((user) =>
      reader(context, user, authority, {
        sections: scope.sections,
        now: new Date(),
      }),
    );
    execution.signal.throwIfAborted();
    return {
      mediaId,
      revision: fence.issuedRevision,
      startedAt,
      authority,
      readers,
      ...options,
    };
  });
}
