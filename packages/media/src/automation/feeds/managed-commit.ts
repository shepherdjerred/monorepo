import { assertActiveRuntime } from "#infrastructure/runtime/authority.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { queueOperation } from "#automation/store.ts";
import { acquisitionInvocation } from "#automation/acquisition-management/invocation.ts";
import { readLibrarySeriesManagement } from "#infrastructure/acquisition-identity/library-management.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { MediaError } from "#application/errors.ts";
import type { FeedMatchTarget, selectFeedCandidateV1 } from "./selection.ts";

type ManagedSelection = Extract<
  NonNullable<Awaited<ReturnType<typeof selectFeedCandidateV1>>>,
  { protocol: "library-episode" }
>;
const hash = (value: unknown) => identityHash(nativeJson(value));
function changed(): never {
  throw new MediaError(
    "library_management_unconfirmed",
    "Feed acquisition needs its unchanged current library approval",
    409,
  );
}

/** Exact target/runtime locks are held; a feed observation never creates requester consent. */
export async function queueManagedFeedMatchV1(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  input: {
    key: string;
    sourceId: string;
    current: Pick<
      FeedMatchTarget,
      | "mediaId"
      | "edition"
      | "editionRootId"
      | "generation"
      | "automationEpoch"
      | "profileId"
    >;
    selected: ManagedSelection;
  },
) {
  const { current, selected } = input;
  const configured = await acquisitionInvocation(context, {
    mediaId: current.mediaId,
  });
  const invocation = configured.libraryManagement;
  if (invocation === undefined)
    throw new Error("Episode feed commit lost its original invocation");
  const grant = await readLibrarySeriesManagement(
    tx,
    {
      mediaIds: [current.mediaId],
      epoch: current.automationEpoch,
      access: selected.access,
    },
    invocation,
  );
  if (grant === null || hash(grant.proof) !== hash(selected.management))
    changed();
  const profile = await tx.qualityProfile.findUniqueOrThrow({
    where: { id: selected.selected.profileId },
  });
  if (
    profile.id !== current.profileId ||
    profile.version !== selected.selected.profileVersion
  )
    changed();
  await assertActiveRuntime(tx);
  await queueOperation(tx, {
    key: input.key,
    kind: "reconcile_media",
    targetId: current.mediaId,
    payload: {
      mediaId: current.mediaId,
      generation: current.generation,
      ...(isProgressiveQualityProfile(QualityRulesSchema.parse(profile.rules))
        ? { feedSourceId: input.sourceId }
        : { releaseId: selected.selected.id }),
      cursor: null,
    },
  });
  context.plexBindingExecution().signal.throwIfAborted();
}
