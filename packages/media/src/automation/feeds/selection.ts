import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import { assessDefaultFeedCandidate } from "#automation/acquisition-candidates.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { acquisitionInvocation } from "#automation/acquisition-management/invocation.ts";
import { readLibrarySeriesManagement } from "#infrastructure/acquisition-identity/library-management.ts";

export type FeedMatchTarget = Prisma.MediaIntentGetPayload<{
  include: { media: { include: { parent: { include: { parent: true } } } } };
}>;

/** An unscoped feed observation cannot supply another cut's identity, consent or predecessor. */
export async function selectFeedCandidateV1(
  context: MediaAutomationContext,
  target: FeedMatchTarget,
  source: ProviderCandidate,
) {
  if (target.edition !== "default") return null;
  const demand = await context.db.mediaRequest.count({
    where: { mediaId: target.mediaId, ...effectiveRequestWhere },
  });
  if (demand === 0)
    return target.media.kind === "movie"
      ? null
      : selectManagedEpisodeFeedCandidate(context, target, source);
  const selected = await assessDefaultFeedCandidate(
    context,
    target.mediaId,
    source,
  );
  return selected === null
    ? null
    : {
        protocol: "default" as const,
        selected,
      };
}

async function selectManagedEpisodeFeedCandidate(
  context: MediaAutomationContext,
  target: FeedMatchTarget,
  source: ProviderCandidate,
) {
  const configured = await acquisitionInvocation(context, {
    mediaId: target.mediaId,
  });
  const invocation = configured.libraryManagement;
  if (invocation === undefined)
    throw new Error(
      "Managed episode feed lost its original configured invocation",
    );
  const management = await readLibrarySeriesManagement(
    context.db,
    {
      mediaIds: [target.mediaId],
      epoch: target.automationEpoch,
      access: invocation.access,
    },
    invocation,
  );
  if (management === null) return null;
  const selected = await assessDefaultFeedCandidate(
    configured,
    target.mediaId,
    source,
  );
  return selected === null
    ? null
    : {
        protocol: "library-episode" as const,
        selected,
        access: invocation.access,
        management: management.proof,
      };
}
