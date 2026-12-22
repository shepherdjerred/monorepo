import type { Prisma } from "#generated/prisma/client.ts";
import { MediaKindSchema, UserRoleSchema } from "#shared/contract.ts";
import {
  IssueCategorySchema,
  IssueEventKindSchema,
  IssueSnapshotSchema,
  IssueStateSchema,
  type MediaIssueDetail,
  type MediaIssueEventView,
  type MediaIssueSummary,
} from "#shared/issues/contract.ts";

export const ISSUE_SUMMARY_INCLUDE = {
  media: {
    select: {
      id: true,
      title: true,
      kind: true,
      year: true,
      parent: {
        select: {
          id: true,
          title: true,
          parent: { select: { id: true, title: true } },
        },
      },
    },
  },
  reporter: {
    select: { id: true, displayName: true },
  },
  _count: {
    select: { events: true },
  },
} as const satisfies Prisma.MediaIssueInclude;

export const ISSUE_DETAIL_INCLUDE = {
  ...ISSUE_SUMMARY_INCLUDE,
  events: {
    orderBy: { createdAt: "asc" as const },
    include: {
      actor: {
        select: { id: true, displayName: true, role: true },
      },
    },
  },
} as const satisfies Prisma.MediaIssueInclude;

export type IssueSummaryRow = Prisma.MediaIssueGetPayload<{
  include: typeof ISSUE_SUMMARY_INCLUDE;
}>;

export type IssueDetailRow = Prisma.MediaIssueGetPayload<{
  include: typeof ISSUE_DETAIL_INCLUDE;
}>;

function resolveRoot(media: IssueSummaryRow["media"]): {
  rootMediaId: string;
  rootTitle: string;
} {
  const root = media.parent?.parent ?? media.parent ?? media;
  return { rootMediaId: root.id, rootTitle: root.title };
}

export function mapIssueSummary(row: IssueSummaryRow): MediaIssueSummary {
  const { rootMediaId, rootTitle } = resolveRoot(row.media);
  return {
    id: row.id,
    mediaId: row.mediaId,
    mediaTitle: row.media.title,
    mediaKind: MediaKindSchema.parse(row.media.kind),
    mediaYear: row.media.year,
    rootMediaId,
    rootTitle,
    reporter: {
      id: row.reporter.id,
      displayName: row.reporter.displayName,
    },
    category: IssueCategorySchema.parse(row.category),
    state: IssueStateSchema.parse(row.state),
    seasonNumber: row.seasonNumber,
    episodeNumber: row.episodeNumber,
    description: row.description,
    ownerNote: row.ownerNote,
    resolutionSummary: row.resolutionSummary,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    eventCount: row._count.events,
  };
}

function mapIssueEvent(
  event: IssueDetailRow["events"][number],
): MediaIssueEventView {
  return {
    id: event.id,
    issueId: event.issueId,
    kind: IssueEventKindSchema.parse(event.kind),
    fromState:
      event.fromState === null ? null : IssueStateSchema.parse(event.fromState),
    toState:
      event.toState === null ? null : IssueStateSchema.parse(event.toState),
    note: event.note,
    metadata: event.metadata ?? null,
    createdAt: event.createdAt.toISOString(),
    actor:
      event.actor === null
        ? null
        : {
            id: event.actor.id,
            displayName: event.actor.displayName,
            role: UserRoleSchema.parse(event.actor.role),
          },
  };
}

export function mapIssueDetail(
  row: IssueDetailRow,
  includeSnapshot: boolean,
): MediaIssueDetail {
  return {
    ...mapIssueSummary(row),
    events: row.events.map(mapIssueEvent),
    snapshot: includeSnapshot ? IssueSnapshotSchema.parse(row.snapshot) : null,
  };
}
