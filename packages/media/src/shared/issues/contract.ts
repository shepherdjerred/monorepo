import { z } from "zod";
import {
  CaseIdSchema,
  RequesterCaseSchema,
  RevisionSchema,
} from "@shepherdjerred/ops-model/support/contract.ts";
import { ISSUE_CATEGORIES } from "#domain/issues/categories.ts";
import { MediaKindSchema } from "#shared/contract.ts";

export const MediaSupportReportReceiptSchema = z.object({
  id: CaseIdSchema,
  revision: RevisionSchema,
});
export const MediaSupportHistorySchema = z.object({
  items: z.array(RequesterCaseSchema),
});

export const CreateMediaIssueRequestSchema = z
  .object({
    category: z.enum(ISSUE_CATEGORIES),
    description: z.string().trim().min(5).max(4000),
    seasonNumber: z.number().int().min(0).max(500).optional(),
    episodeNumber: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export type CreateMediaIssueRequest = z.infer<
  typeof CreateMediaIssueRequestSchema
>;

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
