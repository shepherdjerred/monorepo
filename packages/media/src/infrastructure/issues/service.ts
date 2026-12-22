import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import {
  InvalidIssueTransitionError,
  assertIssueTransition,
  canReporterTransitionIssueState,
  isTerminalIssueState,
  type IssueState,
} from "#domain/issues/state-machine.ts";
import type { Database } from "#infrastructure/database.ts";
import type { MediaIssuesPort } from "#server/media/issue-routes.ts";
import {
  IssueStateSchema,
  type CreateMediaIssueRequest,
  type ListMediaIssuesQuery,
  type MediaIssueDetail,
  type MediaIssueListResponse,
  type MediaIssueSummary,
  type UpdateMediaIssueRequest,
} from "#shared/issues/contract.ts";
import {
  ISSUE_DETAIL_INCLUDE,
  ISSUE_SUMMARY_INCLUDE,
  mapIssueDetail,
  mapIssueSummary,
} from "./queries.ts";
import { captureIssueSnapshot } from "./snapshot.ts";
import {
  dispatchIssueReportedNotification,
  dispatchIssueUpdatedNotification,
} from "#automation/notifications/dispatch/events.ts";

const JsonObjectSchema = z.record(z.string(), z.json());

export async function createMediaIssue(
  db: Database,
  input: {
    actor: MediaActor;
    mediaId: string;
    request: CreateMediaIssueRequest;
  },
): Promise<MediaIssueSummary> {
  const { actor, mediaId, request } = input;
  return db.$transaction(async (tx) => {
    const snapshot = await captureIssueSnapshot(tx, {
      mediaId,
      seasonNumber: request.seasonNumber,
      episodeNumber: request.episodeNumber,
    });
    const serializedSnapshot = JsonObjectSchema.parse(snapshot);

    const created = await tx.mediaIssue.create({
      data: {
        mediaId,
        reporterUserId: actor.id,
        category: request.category,
        state: "open",
        seasonNumber: request.seasonNumber ?? snapshot.target.seasonNumber,
        episodeNumber: request.episodeNumber ?? snapshot.target.episodeNumber,
        description: request.description,
        snapshot: serializedSnapshot,
        events: {
          create: {
            actorUserId: actor.id,
            kind: "created",
            toState: "open",
            note: request.description,
          },
        },
      },
      include: ISSUE_SUMMARY_INCLUDE,
    });

    const event = await tx.applicationEvent.create({
      data: {
        mediaId,
        actorId: actor.id,
        kind: "issue_reported",
        payload: {
          issueId: created.id,
          category: created.category,
          seasonNumber: created.seasonNumber,
          episodeNumber: created.episodeNumber,
        },
      },
    });
    await dispatchIssueReportedNotification(tx, {
      eventId: event.id,
      mediaTitle: created.media.title,
      reporterName: created.reporter.displayName,
      category: created.category,
      description: created.description,
      seasonNumber: created.seasonNumber,
      episodeNumber: created.episodeNumber,
    });
    return mapIssueSummary(created);
  });
}

function stateWhere(
  filter: ListMediaIssuesQuery["state"],
): Prisma.MediaIssueWhereInput["state"] {
  if (filter === undefined || filter === "all") return undefined;
  if (filter === "active") {
    return { in: ["open", "acknowledged", "triaging"] };
  }
  return filter;
}

export async function listMediaIssues(
  db: Database,
  input: {
    actor: MediaActor;
    query: ListMediaIssuesQuery;
  },
): Promise<MediaIssueListResponse> {
  const { actor, query } = input;
  if (query.scope === "all" && actor.role !== "owner") {
    throw new MediaError(
      "forbidden",
      "Viewing all household issues requires the owner role",
      403,
    );
  }
  const effectiveScope =
    actor.role === "owner" ? (query.scope ?? "all") : "mine";

  const where: Prisma.MediaIssueWhereInput = {
    ...(effectiveScope === "mine" ? { reporterUserId: actor.id } : {}),
    ...(query.category === undefined ? {} : { category: query.category }),
    ...(query.mediaId === undefined ? {} : { mediaId: query.mediaId }),
  };
  const stateFilter = stateWhere(query.state);
  if (stateFilter !== undefined) {
    where.state = stateFilter;
  }

  const rows = await db.mediaIssue.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 100,
    include: ISSUE_SUMMARY_INCLUDE,
  });

  return { items: rows.map((row) => mapIssueSummary(row)) };
}

export async function getMediaIssue(
  db: Database,
  input: {
    actor: MediaActor;
    issueId: string;
  },
): Promise<MediaIssueDetail> {
  const { actor, issueId } = input;
  const row = await db.mediaIssue.findUnique({
    where: { id: issueId },
    include: ISSUE_DETAIL_INCLUDE,
  });
  if (row === null) {
    throw new MediaError("issue_not_found", "Issue not found", 404);
  }
  const isOwner = actor.role === "owner";
  if (!isOwner && row.reporterUserId !== actor.id) {
    throw new MediaError(
      "forbidden",
      "You do not have access to this issue",
      403,
    );
  }
  return mapIssueDetail(row, isOwner);
}

function authorizeIssueUpdate(input: {
  actor: MediaActor;
  reporterUserId: string;
  fromState: IssueState;
  request: UpdateMediaIssueRequest;
}): void {
  const { actor, reporterUserId, fromState, request } = input;
  if (actor.role === "owner") return;

  if (reporterUserId !== actor.id) {
    throw new MediaError(
      "forbidden",
      "You can only update issues you reported",
      403,
    );
  }
  if (request.resolutionSummary !== undefined) {
    throw new MediaError(
      "forbidden",
      "Only the library owner can record a resolution summary",
      403,
    );
  }
  if (
    request.state !== undefined &&
    !canReporterTransitionIssueState(fromState, request.state)
  ) {
    throw new MediaError(
      "forbidden",
      "Members may only reopen their own resolved issues",
      403,
    );
  }
}

function nextResolvedAt(
  current: Date | null,
  nextState: IssueState | undefined,
): Date | null {
  if (nextState === undefined) return current;
  if (isTerminalIssueState(nextState)) return new Date();
  if (nextState === "open") return null;
  return current;
}

function validateTransitionOrThrow(
  fromState: IssueState,
  toState: IssueState | undefined,
): void {
  if (toState === undefined) return;
  try {
    assertIssueTransition(fromState, toState);
  } catch (error) {
    if (error instanceof InvalidIssueTransitionError) {
      throw new MediaError(error.code, error.message, 409);
    }
    throw error;
  }
}

function buildIssueUpdateData(input: {
  actorId: string;
  isOwner: boolean;
  fromState: IssueState;
  resolvedAt: Date | null;
  request: UpdateMediaIssueRequest;
}): Prisma.MediaIssueUpdateInput {
  const { actorId, isOwner, fromState, resolvedAt, request } = input;
  const nextState = request.state ?? fromState;
  const eventNote = request.note ?? request.resolutionSummary ?? null;
  return {
    state: nextState,
    resolvedAt: nextResolvedAt(resolvedAt, request.state),
    ...(isOwner && request.note !== undefined
      ? { ownerNote: request.note }
      : {}),
    ...(isOwner && request.resolutionSummary !== undefined
      ? { resolutionSummary: request.resolutionSummary }
      : {}),
    events: {
      create: {
        actorUserId: actorId,
        kind: request.state === undefined ? "comment" : "state_changed",
        fromState: request.state === undefined ? null : fromState,
        toState: request.state ?? null,
        note: eventNote,
        ...(request.resolutionSummary === undefined
          ? {}
          : { metadata: { resolutionSummary: request.resolutionSummary } }),
      },
    },
  };
}

export async function updateMediaIssue(
  db: Database,
  input: {
    actor: MediaActor;
    issueId: string;
    request: UpdateMediaIssueRequest;
  },
): Promise<MediaIssueDetail> {
  const { actor, issueId, request } = input;
  const isOwner = actor.role === "owner";

  return db.$transaction(async (tx) => {
    const existing = await tx.mediaIssue.findUnique({
      where: { id: issueId },
      select: {
        id: true,
        mediaId: true,
        reporterUserId: true,
        state: true,
        resolvedAt: true,
      },
    });
    if (existing === null) {
      throw new MediaError("issue_not_found", "Issue not found", 404);
    }

    const fromState = IssueStateSchema.parse(existing.state);
    authorizeIssueUpdate({
      actor,
      reporterUserId: existing.reporterUserId,
      fromState,
      request,
    });
    validateTransitionOrThrow(fromState, request.state);

    const updated = await tx.mediaIssue.update({
      where: { id: existing.id },
      data: buildIssueUpdateData({
        actorId: actor.id,
        isOwner,
        fromState,
        resolvedAt: existing.resolvedAt,
        request,
      }),
      include: ISSUE_DETAIL_INCLUDE,
    });

    const eventKind =
      request.state === "resolved" ? "issue_resolved" : "issue_updated";
    const toState = request.state ?? fromState;
    const event = await tx.applicationEvent.create({
      data: {
        mediaId: existing.mediaId,
        actorId: actor.id,
        kind: eventKind,
        payload: {
          issueId: existing.id,
          fromState,
          toState,
          hasNote: request.note !== undefined,
          hasResolutionSummary: request.resolutionSummary !== undefined,
          ...(request.note === undefined ? {} : { ownerNote: request.note }),
          ...(request.resolutionSummary === undefined
            ? {}
            : { resolutionSummary: request.resolutionSummary }),
        },
      },
    });
    await dispatchIssueUpdatedNotification(tx, {
      eventId: event.id,
      kind: eventKind,
      actorId: actor.id,
      reporterUserId: existing.reporterUserId,
      mediaTitle: updated.media.title,
      seasonNumber: updated.seasonNumber,
      episodeNumber: updated.episodeNumber,
      toState,
      ...(request.note === undefined ? {} : { ownerNote: request.note }),
      ...(request.resolutionSummary === undefined
        ? {}
        : { resolutionSummary: request.resolutionSummary }),
    });
    return mapIssueDetail(updated, isOwner);
  });
}

export function createMediaIssuesService(db: Database): MediaIssuesPort {
  return {
    createIssue: (actor, mediaId, request) =>
      createMediaIssue(db, { actor, mediaId, request }),
    listIssues: (actor, query) => listMediaIssues(db, { actor, query }),
    getIssue: (actor, issueId) => getMediaIssue(db, { actor, issueId }),
    updateIssue: (actor, issueId, request) =>
      updateMediaIssue(db, { actor, issueId, request }),
  };
}
