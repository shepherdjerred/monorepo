import { z } from "zod";
import {
  ISSUE_CATEGORIES,
  ISSUE_EVENT_KINDS,
  ISSUE_STATES,
} from "#domain/issues/state-machine.ts";
import { MediaKindSchema, UserRoleSchema } from "#shared/contract.ts";

export const IssueCategorySchema = z.enum(ISSUE_CATEGORIES);
export const IssueStateSchema = z.enum(ISSUE_STATES);
export const IssueEventKindSchema = z.enum(ISSUE_EVENT_KINDS);
export const IssueScopeFilterSchema = z.enum(["mine", "all"]);
export const IssueStateFilterSchema = z.enum([
  "all",
  "active",
  ...ISSUE_STATES,
]);

export type IssueStateFilter = z.infer<typeof IssueStateFilterSchema>;

export const CreateMediaIssueRequestSchema = z
  .object({
    category: IssueCategorySchema,
    description: z.string().trim().min(5).max(4000),
    seasonNumber: z.number().int().min(0).max(500).optional(),
    episodeNumber: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export type CreateMediaIssueRequest = z.infer<
  typeof CreateMediaIssueRequestSchema
>;

export const UpdateMediaIssueRequestSchema = z
  .object({
    state: IssueStateSchema.optional(),
    note: z.string().trim().min(1).max(4000).optional(),
    resolutionSummary: z.string().trim().min(1).max(4000).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.state !== undefined ||
      value.note !== undefined ||
      value.resolutionSummary !== undefined,
    { message: "Provide at least one of state, note, or resolutionSummary" },
  );

export type UpdateMediaIssueRequest = z.infer<
  typeof UpdateMediaIssueRequestSchema
>;

export const ListMediaIssuesQuerySchema = z.object({
  state: IssueStateFilterSchema.optional(),
  category: IssueCategorySchema.optional(),
  mediaId: z.string().min(1).max(200).optional(),
  scope: IssueScopeFilterSchema.optional(),
});

export type ListMediaIssuesQuery = z.infer<typeof ListMediaIssuesQuerySchema>;

export const IssueSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  capturedAt: z.string(),
  target: z.object({
    mediaId: z.string(),
    kind: MediaKindSchema,
    title: z.string(),
    year: z.number().int().nullable(),
    tmdbId: z.number().int().nullable(),
    availability: z.string(),
    parentId: z.string().nullable(),
    seasonNumber: z.number().int().nullable(),
    episodeNumber: z.number().int().nullable(),
    reportedSeasonNumber: z.number().int().nullable(),
    reportedEpisodeNumber: z.number().int().nullable(),
  }),
  intent: z
    .object({
      edition: z.string(),
      variant: z.string().nullable(),
      plexEditionLabel: z.string().nullable(),
      upgradeLocked: z.boolean(),
      availability: z.string(),
      monitoring: z.boolean(),
      desiredPresence: z.boolean(),
      profileName: z.string().nullable(),
    })
    .nullable(),
  assets: z.array(
    z.object({
      id: z.string(),
      path: z.string(),
      state: z.string(),
      sizeBytes: z.number().int().nonnegative(),
      variant: z.string().nullable(),
      plexEditionLabel: z.string().nullable(),
      upgradeLocked: z.boolean(),
      plexPublishedAt: z.string().nullable(),
      properties: z.unknown(),
    }),
  ),
  subtitles: z.array(
    z.object({
      id: z.string(),
      assetId: z.string(),
      language: z.string(),
      providerId: z.string(),
      state: z.string(),
      qualityStatus: z.string(),
      storageKind: z.string(),
      path: z.string().nullable(),
      forced: z.boolean().nullable(),
      hearingImpaired: z.boolean().nullable(),
      codec: z.string().nullable(),
    }),
  ),
  attempts: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      edition: z.string(),
      variant: z.string().nullable(),
      releaseTitle: z.string(),
      providerId: z.string(),
      failure: z.unknown().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
      torrent: z
        .object({
          id: z.string(),
          infoHash: z.string(),
          state: z.string(),
          providerId: z.string(),
          observedAt: z.string().nullable(),
          observation: z.unknown().nullable(),
        })
        .nullable(),
    }),
  ),
  plexBindings: z.array(
    z.object({
      id: z.string(),
      serverMachineId: z.string(),
      sectionKey: z.string(),
      ratingKey: z.string(),
      partKey: z.string().nullable(),
      filePath: z.string(),
      assetId: z.string().nullable(),
      verifiedAt: z.string(),
    }),
  ),
  recentOperations: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      status: z.string(),
      createdAt: z.string(),
      updatedAt: z.string(),
      result: z.unknown().nullable(),
    }),
  ),
});

export type IssueSnapshot = z.infer<typeof IssueSnapshotSchema>;

export const MediaIssueEventViewSchema = z.object({
  id: z.string(),
  issueId: z.string(),
  kind: IssueEventKindSchema,
  fromState: IssueStateSchema.nullable(),
  toState: IssueStateSchema.nullable(),
  note: z.string().nullable(),
  metadata: z.unknown().nullable(),
  createdAt: z.string(),
  actor: z
    .object({
      id: z.string(),
      displayName: z.string(),
      role: UserRoleSchema,
    })
    .nullable(),
});

export type MediaIssueEventView = z.infer<typeof MediaIssueEventViewSchema>;

export const MediaIssueSummarySchema = z.object({
  id: z.string(),
  mediaId: z.string(),
  mediaTitle: z.string(),
  mediaKind: MediaKindSchema,
  mediaYear: z.number().int().nullable(),
  rootMediaId: z.string(),
  rootTitle: z.string(),
  reporter: z.object({
    id: z.string(),
    displayName: z.string(),
  }),
  category: IssueCategorySchema,
  state: IssueStateSchema,
  seasonNumber: z.number().int().nullable(),
  episodeNumber: z.number().int().nullable(),
  description: z.string(),
  ownerNote: z.string().nullable(),
  resolutionSummary: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
  eventCount: z.number().int().nonnegative(),
});

export type MediaIssueSummary = z.infer<typeof MediaIssueSummarySchema>;

export const MediaIssueDetailSchema = MediaIssueSummarySchema.extend({
  events: z.array(MediaIssueEventViewSchema),
  snapshot: IssueSnapshotSchema.nullable(),
});

export type MediaIssueDetail = z.infer<typeof MediaIssueDetailSchema>;

export const MediaIssueListResponseSchema = z.object({
  items: z.array(MediaIssueSummarySchema),
});

export type MediaIssueListResponse = z.infer<
  typeof MediaIssueListResponseSchema
>;
