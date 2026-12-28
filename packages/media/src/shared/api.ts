import { StuckRequestSchema } from "#shared/loud-failures/stuck.ts";
import { ArrivingFromSchema } from "#shared/legacy-handover/contract.ts";
import { z } from "zod";
import { MatchedFormatSchema } from "./interactive-search/matched-format.ts";
import { MediaVisibilitySchema } from "./visibility/detail.ts";
import { MovieImportProgressSchema } from "./visibility/import-progress.ts";
import {
  SubtitlePolicySchema,
  SubtitlePolicySatisfactionSchema,
} from "./subtitle-policy.ts";
import { OwnerHealthReasonSchema } from "./notification-authority.ts";
import { ResolvedProfileSchema } from "#domain/resolved-contract.ts";
import {
  ManagedGuideSchema,
  ProgressiveRankSchema,
} from "./quality-guide/contract.ts";
import { ResolvedEvidenceProtocolSchema } from "#domain/resolved-evidence.ts";
import { ArtworkSchema } from "./artwork/contract.ts";
import { MediaReferenceSchema } from "./household/media-reference.ts";
import {
  CatalogLibraryStateSchema,
  LibraryAccessSchema,
  RuntimeMinutesSchema,
} from "./catalog/contract.ts";
import {
  MediaItemSchema,
  RequestSchema,
  UserSchema,
  RemovalConfirmationSchema,
} from "./contract.ts";
import {
  InterestStateSchema,
  KeepingPolicySchema,
} from "./household/interests.ts";
import {
  LibraryKeepingSchema,
  LibraryPolicySchema,
} from "./household/library.ts";
import { ViewerWatchSchema } from "./watch-history/contract.ts";

export const DateTimeSchema = z
  .union([z.date(), z.iso.datetime()])
  .transform((value) => (value instanceof Date ? value.toISOString() : value));
export const DOWNLOAD_PROGRESS_MAX_AGE_MS = 300_000;
export const CommandResultSchema = z.object({
  operationId: z.string().optional(),
  requestId: z.string().optional(),
  mediaId: z.string().optional(),
  profileId: z.string().optional(),
  userId: z.string().optional(),
  runId: z.uuid().optional(),
  handoffId: z.uuid().optional(),
  nativeRecoveryId: z.uuid().optional(),
  subtitleId: z.uuid().optional(),
  status: z.enum(["queued", "completed"]).optional(),
  version: z.number().int().optional(),
  restricted: z.boolean().optional(),
});
export const RequestListSchema = z.array(
  RequestSchema.extend({
    media: MediaItemSchema,
    // The movie or series the requested row belongs to; a season or episode
    // row names its series here, and a root row repeats its own title.
    rootMediaId: z.string(),
    rootTitle: z.string(),
    artwork: ArtworkSchema,
    importProgress: MovieImportProgressSchema.optional(),
    arrivingFrom: ArrivingFromSchema.optional(),
    stuck: StuckRequestSchema.optional(),
    diskSizeBytes: z.number().int().nonnegative().optional(),
    airing: z
      .strictObject({
        state: z.enum(["upcoming", "monitoring"]),
        nextAirDate: z.iso.date().nullable(),
      })
      .optional(),
    download: z
      .strictObject({
        progress: z.number().min(0).lt(1),
        etaSeconds: z.int().nonnegative().nullable(),
        observedAt: z.iso.datetime(),
        // Groups requests sharing the same transfer within this response.
        transferGroup: z.int().nonnegative(),
      })
      .optional(),
  }),
);
export const OperationListSchema = z.array(
  z.object({
    id: z.string(),
    kind: z.string(),
    targetId: z.string().nullable(),
    mediaId: z.string().nullable(),
    status: z.enum(["queued", "running", "completed", "failed", "reconciling"]),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
  }),
);
export const RemovalListSchema = z.array(
  z.object({
    id: z.string(),
    mediaId: z.string(),
    rootMediaId: z.string(),
    rootTitle: z.string(),
    artwork: ArtworkSchema,
    state: z.string(),
    graceUntil: DateTimeSchema.nullable(),
    purgeAfter: DateTimeSchema.nullable(),
    media: z.object({
      title: z.string(),
      kind: z.string(),
      version: z.number().int(),
    }),
  }),
);
export const NotificationListSchema = z.array(
  z.object({
    id: z.string(),
    channel: z.string(),
    state: z.string(),
    version: z.number().int(),
    failureReason: z.string().nullable(),
    providerStatus: z.string().nullable(),
    attempts: z.number().int(),
    acceptedAt: DateTimeSchema.nullable(),
    readAt: DateTimeSchema.nullable().optional(),
    title: z.string().nullable().optional(),
    body: z.string().nullable().optional(),
    href: z.string().nullable().optional(),
    createdAt: DateTimeSchema,
    event: z.object({
      // One event is delivered once per channel: rows that share this id are
      // the same notification.
      id: z.string(),
      mediaId: z.string().nullable(),
      kind: z.string(),
      // The item the event is about. Null when the event names no item, the
      // item no longer exists, or the event was addressed to an owner and the
      // reader no longer is one.
      media: MediaReferenceSchema.nullable(),
      healthReason: OwnerHealthReasonSchema.optional(),
      healthState: z.enum(["superseded", "invalid"]).optional(),
      interestRequestId: z.uuid().optional(),
      interestRevision: z.int().nonnegative().optional(),
    }),
  }),
);
export const ProfileListSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    version: z.number().int(),
    rules: z.json(),
  }),
);
export const UserListSchema = z.array(UserSchema);
export const MediaDetailSchema = MediaItemSchema.extend({
  // The movie or series this row belongs to: its art and synopsis, and the
  // TMDB identity of its catalog page (null when it has none).
  rootMediaId: z.string(),
  rootTitle: z.string(),
  artwork: ArtworkSchema,
  overview: z.string().nullable(),
  // This row's own runtime: a film's, or an episode's. A series and a season
  // store none, and nothing is summed or averaged for them.
  runtimeMinutes: RuntimeMinutesSchema,
  catalog: z
    .object({
      kind: z.enum(["movie", "series"]),
      externalId: z.number().int(),
    })
    .nullable(),
  // How long the household keeps the root title, derived as its item on
  // `GET /library` is: a season or episode reports its series'. They follow the
  // title's default target, not the list: a title the list has stopped showing
  // still reports them. `libraryKeeping` is null without a default target.
  policy: LibraryPolicySchema,
  libraryKeeping: LibraryKeepingSchema.nullable(),
  // The household members who follow the root title, by name only; `me` marks
  // the reader's own entry. Empty when nobody follows it. Null when the names
  // are withheld from this reader: an account the owner restricted, or a title
  // in a Plex library the reader may not open.
  followers: z
    .array(z.object({ displayName: z.string(), me: z.boolean() }))
    .nullable(),
  visibility: MediaVisibilitySchema,
  importProgress: MovieImportProgressSchema.optional(),
  arrivingFrom: ArrivingFromSchema.optional(),
  subtitlePolicies: z
    .array(
      z.object({
        id: z.string(),
        version: z.int(),
        rules: SubtitlePolicySchema,
      }),
    )
    .default([]),
  removalConfirmation: RemovalConfirmationSchema.optional(),
  children: z.array(MediaItemSchema),
  intent: z
    .object({
      generation: z.number().int(),
      desiredPresence: z.boolean(),
      monitoring: z.boolean(),
      profileId: z.string().nullable(),
      variant: z.string().nullable().default(null),
      plexEditionLabel: z.string().nullable().default(null),
      upgradeLocked: z.boolean().default(false),
      version: z.number().int(),
      intentionallyRemovedAt: DateTimeSchema.nullable(),
    })
    .nullable(),
  requests: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      variant: z.string().nullable().default(null),
      subtitleLanguages: z.array(z.string()),
      version: z.number().int(),
      user: z.object({ displayName: z.string() }),
      // The request's interest, named as `GET /request-interests` names it and
      // as an interest command expects it. All three are null for a request
      // with no interest of its own: one a series or season request spread onto
      // this row, whose interest is managed on that original request. While
      // `keepingPolicy` is `keep`, the command refuses `drop` and `finished`.
      interestRevision: z.int().nonnegative().nullable(),
      interestState: InterestStateSchema.nullable(),
      keepingPolicy: KeepingPolicySchema.nullable(),
    }),
  ),
  holds: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      until: DateTimeSchema.nullable(),
      isPin: z.boolean(),
    }),
  ),
  retention: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      graceUntil: DateTimeSchema.nullable(),
      purgeAfter: DateTimeSchema.nullable(),
      version: z.number().int(),
    }),
  ),
  watchStates: z.array(
    z.object({
      userId: z.string(),
      watched: z.boolean(),
      observedAt: DateTimeSchema,
    }),
  ),
  viewerWatch: ViewerWatchSchema.nullable().optional(),
  assets: z.array(
    z.object({
      current: z.boolean(),
      edition: z.string(),
      asset: z.object({
        id: z.string(),
        variant: z.string().nullable().default(null),
        plexEditionLabel: z.string().nullable().default(null),
        upgradeLocked: z.boolean().default(false),
        properties: z.json(),
        state: z.string(),
        createdAt: DateTimeSchema,
        subtitleStatus:
          SubtitlePolicySatisfactionSchema.nullable().default(null),
        subtitles: z.array(
          z.object({
            id: z.string(),
            language: z.string(),
            providerId: z.string(),
            state: z.string(),
            qualityStatus: z.string(),
            storageKind: z.string(),
            accepted: z.boolean(),
            forced: z.boolean().nullable(),
            hearingImpaired: z.boolean().nullable(),
          }),
        ),
      }),
    }),
  ),
  events: z.array(
    z.object({ id: z.string(), kind: z.string(), createdAt: DateTimeSchema }),
  ),
});
export const CatalogItemSchema = z.object({
  externalId: z.number().int(),
  kind: z.enum(["movie", "series"]),
  title: z.string(),
  overview: z.string(),
  date: z.string(),
  posterPath: z.string().nullable(),
  backdropPath: z.string().nullable(),
  originalLanguage: z.string(),
  // Null when the household does not have the title or the actor may not see it.
  library: CatalogLibraryStateSchema.nullable(),
  viewerWatch: ViewerWatchSchema.nullable().optional(),
});
/** One page of search results or of a discover feed. */
export const CatalogSearchSchema = z.object({
  page: z.number().int(),
  totalPages: z.number().int(),
  libraryAccess: LibraryAccessSchema,
  results: z.array(CatalogItemSchema),
});
export const CatalogDetailSchema = CatalogItemSchema.extend({
  libraryAccess: LibraryAccessSchema,
  // A film's runtime as TMDB lists it. Always null for a series: TMDB gives a
  // series no runtime, only typical episode lengths, which are not one.
  runtimeMinutes: RuntimeMinutesSchema,
  seasons: z.array(
    z.object({
      externalId: z.number().int(),
      seasonNumber: z.number().int(),
      episodeCount: z.number().int(),
      title: z.string(),
    }),
  ),
});

export type CommandResult = z.output<typeof CommandResultSchema>;
export type RequestList = z.output<typeof RequestListSchema>;
export type OperationList = z.output<typeof OperationListSchema>;
export type RemovalList = z.output<typeof RemovalListSchema>;
export type NotificationList = z.output<typeof NotificationListSchema>;
export type ProfileList = z.output<typeof ProfileListSchema>;
export type UserList = z.output<typeof UserListSchema>;
export type MediaDetail = z.output<typeof MediaDetailSchema>;
export type CatalogSearch = z.output<typeof CatalogSearchSchema>;
export type CatalogDetail = z.output<typeof CatalogDetailSchema>;

export const PublicReleaseAttributesSchema = z.object({
  mediaIds: z.array(z.string()),
  identityConfidence: z.enum(["exact", "ambiguous", "mismatch"]),
  quality: z.string(),
  codec: z.string(),
  audioLanguages: z.array(z.string()),
  videoCompatibility: z
    .enum(["compatible", "incompatible", "unknown"])
    .optional(),
  sizeBytes: z.number().int().nonnegative(),
  scoreTags: z.array(z.string()),
  resolvedEvidence: ResolvedEvidenceProtocolSchema.optional(),
});
export const PublicReleaseEvaluationSchema = z.object({
  accepted: z.boolean(),
  qualityRank: z.number().int(),
  score: z.number(),
  matchedFormats: z.array(MatchedFormatSchema).optional(),
  fallbackDistanceBytes: z.int().nonnegative().optional(),
  progressive: ProgressiveRankSchema.optional(),
  reasons: z.array(
    z.union([
      z.string().regex(/^resolved_[a-z0-9_.:-]{1,150}$/u),
      z.enum([
        "identity_unconfirmed",
        "coverage_unspecified",
        "incomplete_coverage",
        "quality_rejected",
        "codec_rejected",
        "audio_language_missing",
        "size_unknown",
        "size_rejected",
        "score_below_minimum",
      ]),
    ]),
  ),
});
export const ReleaseListSchema = z.array(
  z.object({
    id: z.string(),
    providerId: z.string(),
    title: z.string(),
    attributes: PublicReleaseAttributesSchema,
    evaluation: PublicReleaseEvaluationSchema,
    createdAt: DateTimeSchema,
  }),
);
export const QualityRulesSchema = z
  .object({
    qualities: z.array(z.string().min(1)).min(1),
    rejectedCodecs: z.array(z.string()),
    requiredAudioLanguages: z.array(z.string()),
    minimumBytes: z.number().int().nonnegative(),
    maximumBytes: z.number().int().positive(),
    minimumScore: z.number(),
    tagScores: z.record(z.string(), z.number()),
    cutoffQuality: z.string(),
    cutoffScore: z.number(),
    resolved: ResolvedProfileSchema.optional(),
    managedGuide: ManagedGuideSchema.optional(),
  })
  .strict()
  .refine(
    (rules) =>
      rules.minimumBytes <= rules.maximumBytes &&
      new Set(rules.qualities).size === rules.qualities.length &&
      rules.qualities.includes(rules.cutoffQuality),
    "Invalid size range, quality order, or cutoff",
  );
export const SaveQualityProfileSchema = z
  .object({
    id: z.string().optional(),
    expectedVersion: z.number().int().nonnegative(),
    name: z.string().trim().min(1).max(100),
    rules: QualityRulesSchema,
  })
  .strict();
export type ReleaseList = z.output<typeof ReleaseListSchema>;
export type SaveQualityProfile = z.output<typeof SaveQualityProfileSchema>;
export const ProfileDefaultsSchema = z.array(
  z.object({
    kind: z.enum(["movie", "series"]),
    profileId: z.string().min(1),
    version: z.number().int().nonnegative(),
  }),
);
export type ProfileDefaults = z.output<typeof ProfileDefaultsSchema>;
