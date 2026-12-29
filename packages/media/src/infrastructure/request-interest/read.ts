import type { Database } from "#infrastructure/database.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { INTEREST_POLICY } from "#domain/household/interests.ts";
import { RequestInterestListSchema } from "#shared/household/interests.ts";
import type {
  ApplicationEvent,
  MediaRequest,
} from "#generated/prisma/client.ts";
import { currentInterestNotice } from "./notice-identity.ts";
import {
  artworkAncestrySelect,
  rootArtwork,
} from "#infrastructure/library/views/artwork.ts";

/**
 * A request's interest as another read may carry it beside the request. Only a
 * direct request has one: `GET /request-interests` lists no other, and an
 * interest command refuses a row that a series or season request spread onto
 * an episode, whose interest is managed on that original request.
 */
export function requestOwnInterest(
  request: Pick<
    MediaRequest,
    "direct" | "interestRevision" | "interestState" | "keepingPolicy"
  >,
) {
  return request.direct
    ? {
        interestRevision: request.interestRevision,
        interestState: request.interestState,
        keepingPolicy: request.keepingPolicy,
      }
    : { interestRevision: null, interestState: null, keepingPolicy: null };
}

const REQUEST_INTEREST_PAGE_LIMIT = 200;
const MAX_PRIVATE_DELIVERIES_PER_PAGE = REQUEST_INTEREST_PAGE_LIMIT * 2;

async function loadInterestNotices(db: Database, eventIds: readonly string[]) {
  if (eventIds.length === 0)
    return { deliveries: [], eventById: new Map<string, ApplicationEvent>() };
  const [deliveries, events] = await Promise.all([
    db.notificationDelivery.findMany({
      where: {
        eventId: { in: [...eventIds] },
        channel: { in: ["email", "discord"] },
      },
      take: MAX_PRIVATE_DELIVERIES_PER_PAGE + 1,
    }),
    db.applicationEvent.findMany({
      where: { id: { in: [...eventIds] } },
      take: REQUEST_INTEREST_PAGE_LIMIT,
    }),
  ]);
  if (deliveries.length > MAX_PRIVATE_DELIVERIES_PER_PAGE)
    throw new Error(
      "Request interest page has duplicate private delivery identities",
    );
  return {
    deliveries,
    eventById: new Map(events.map((event) => [event.id, event])),
  };
}

/**
 * `include.artwork` is the caller's explicit opt-in. The row contract is
 * strict, so an unrequested field would be rejected by a browser tab on an
 * earlier client.
 */
export async function listRequestInterests(
  db: Database,
  actor: MediaActor,
  cursor: string | null,
  include?: { artwork: boolean },
) {
  const currentActor = await db.mediaUser.findUnique({
    where: { id: actor.id },
  });
  if (currentActor === null)
    throw new MediaError("unauthenticated", "Sign in again", 401);
  const rows = await db.mediaRequest.findMany({
    where: {
      direct: true,
      origin: "person",
      ...(currentActor.role === "owner" && !currentActor.restricted
        ? {}
        : { userId: currentActor.id }),
      ...(cursor === null ? {} : { id: { gt: cursor } }),
    },
    include: { media: { select: { title: true, ...artworkAncestrySelect } } },
    orderBy: { id: "asc" },
    take: REQUEST_INTEREST_PAGE_LIMIT + 1,
  });
  const hasMore = rows.length > REQUEST_INTEREST_PAGE_LIMIT;
  const requests = hasMore ? rows.slice(0, REQUEST_INTEREST_PAGE_LIMIT) : rows;
  const now = new Date();
  const eventIds = requests.flatMap((request) =>
    request.interestNoticeEventId === null
      ? []
      : [request.interestNoticeEventId],
  );
  const { deliveries, eventById } = await loadInterestNotices(db, eventIds);
  return RequestInterestListSchema.parse({
    items: requests.map((request) => ({
      requestId: request.id,
      mediaId: request.mediaId,
      edition: request.edition,
      userId: request.userId,
      title: request.media.title,
      keepingPolicy: request.keepingPolicy,
      interestState: request.interestState,
      version: request.version,
      interestRevision: request.interestRevision,
      renewedAt: request.interestRenewedAt.toISOString(),
      releasedAt: request.interestReleasedAt?.toISOString() ?? null,
      releaseReason: request.interestReleaseReason,
      noticeEventId: request.interestNoticeEventId,
      replyBy:
        request.interestNoticeAcceptedAt === null
          ? null
          : new Date(
              request.interestNoticeAcceptedAt.getTime() +
                INTEREST_POLICY.replyMs,
            ).toISOString(),
      ...noticeDeliveryStatus(
        request,
        deliveries,
        now,
        request.interestNoticeEventId === null
          ? undefined
          : eventById.get(request.interestNoticeEventId),
      ),
      ...(include?.artwork === true
        ? { artwork: rootArtwork(request.media) }
        : {}),
    })),
    nextCursor: hasMore ? (requests.at(-1)?.id ?? null) : null,
  });
}

function noticeDeliveryStatus(
  request: MediaRequest,
  deliveries: {
    userId: string;
    eventId: string;
    state: string;
    providerStatus: string | null;
    reconciledAt: Date | null;
    acceptedAt: Date | null;
  }[],
  now: Date,
  event: ApplicationEvent | undefined,
) {
  if (
    request.interestNoticeEventId === null ||
    request.interestNoticeRevision !== request.interestRevision
  )
    return { noticeDeliveryState: null, noticeReason: null };
  const noticeEvent = currentInterestNotice(request, event);
  if (noticeEvent === null)
    return {
      noticeDeliveryState: "attention",
      noticeReason: "notice_identity_changed",
    };
  if (
    request.interestNoticeViewedAt !== null &&
    request.interestNoticeViewedAt >= noticeEvent.createdAt &&
    request.interestNoticeViewedAt <= now
  )
    return { noticeDeliveryState: "accepted", noticeReason: null };
  const selected = deliveries.filter(
    (delivery) =>
      delivery.eventId === request.interestNoticeEventId &&
      delivery.userId === request.userId,
  );
  if (
    selected.some(
      (delivery) =>
        delivery.state === "accepted" &&
        delivery.providerStatus !== "bounced" &&
        delivery.acceptedAt !== null &&
        delivery.acceptedAt >= noticeEvent.createdAt &&
        delivery.acceptedAt <= now &&
        delivery.reconciledAt !== null &&
        delivery.reconciledAt <= now &&
        now.getTime() - delivery.reconciledAt.getTime() <= 60_000,
    )
  )
    return { noticeDeliveryState: "accepted", noticeReason: null };
  if (
    selected.some(
      (delivery) =>
        delivery.state === "pending" || delivery.state === "sending",
    )
  )
    return {
      noticeDeliveryState: "pending",
      noticeReason: "private_notice_pending",
    };
  return {
    noticeDeliveryState: "attention",
    noticeReason:
      selected.length === 0
        ? "verified_private_channel_missing"
        : "private_notice_unconfirmed",
  };
}
