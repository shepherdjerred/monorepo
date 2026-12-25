import {
  CommandResultSchema,
  ProfileDefaultsSchema,
  ProfileListSchema,
  UserListSchema,
} from "#shared/api.ts";
import { ProviderListSchema, SubtitleTargetListSchema } from "#shared/admin.ts";
import {
  ActiveDownloadsResponseSchema,
  ProviderTestResponseSchema,
} from "#shared/interactive-search/contract.ts";
import { CapacityViewSchema } from "#shared/capacity/view.ts";
import { RuntimeStateSchema } from "#shared/runtime/contract.ts";
import {
  NumberingEpisodeListSchema,
  NumberingSeriesListSchema,
} from "#shared/numbering.ts";
import { PlexProfilesSchema } from "#shared/plex-admin.ts";
import {
  QualityGuideFormatCatalogSchema,
  QualityGuideStatusSchema,
} from "#shared/quality-guide/view.ts";
import {
  CollectorActivationResultSchema,
  DEFAULT_STALE_LIBRARY_RULES,
  LibraryScanSummarySchema,
  StaleLibraryRulesViewSchema,
  SystemOverviewSchema,
} from "#shared/system/contract.ts";
import { qualityGuideFormatCatalog } from "#domain/quality-guide/format-catalog.ts";
import {
  endpoint,
  type FixtureEndpoint,
} from "#testing/fixture-api/endpoint.ts";
import {
  activeDownloadsFixture,
  providerTestFixture,
} from "#testing/fixture-api/fixtures/interactive-search.ts";
import {
  capacityView,
  numberingEpisodes,
  numberingSeries,
  plexProfiles,
  providerList,
  subtitleTargets,
} from "#testing/fixture-api/fixtures/owner.ts";
import {
  PROFILE_IDS,
  profileDefaults,
  profileList,
  qualityGuideStatus,
} from "#testing/fixture-api/fixtures/profiles.ts";
import {
  FEATURED,
  resolveMedia,
} from "#testing/fixture-api/fixtures/titles.ts";
import { HOUSEHOLD } from "#testing/fixture-api/personas.ts";

/**
 * Quality profiles. Profiles are owner data: a member's list read succeeds,
 * empty, and the defaults refuse a member.
 */
const shared: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/profiles",
    schema: ProfileListSchema,
    respond: (request) => (request.persona === "owner" ? profileList() : []),
    samples: ["/profiles"],
  }),
  endpoint({
    path: "/profile-defaults",
    access: "owner",
    schema: ProfileDefaultsSchema,
    respond: () => profileDefaults(),
    samples: ["/profile-defaults"],
  }),
];

const administration: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/admin/users",
    access: "owner",
    schema: UserListSchema,
    respond: () => [...HOUSEHOLD],
    samples: ["/admin/users"],
  }),
  endpoint({
    path: "/admin/providers",
    access: "owner",
    schema: ProviderListSchema,
    respond: () => providerList(),
    samples: ["/admin/providers"],
  }),
  endpoint({
    path: "/manage/downloads",
    access: "owner",
    schema: ActiveDownloadsResponseSchema,
    respond: () => activeDownloadsFixture(),
    samples: ["/manage/downloads"],
  }),
  endpoint({
    method: "POST",
    path: "/manage/providers/:id/test",
    access: "owner",
    schema: ProviderTestResponseSchema,
    respond: (request) => providerTestFixture(request.param("id")),
    samples: [
      "/manage/providers/privatehd/test",
      "/manage/providers/avistaz/test",
    ],
  }),
  endpoint({
    path: "/admin/capacity",
    access: "owner",
    schema: CapacityViewSchema,
    respond: () => capacityView(),
    samples: ["/admin/capacity"],
  }),
  endpoint({
    path: "/admin/plex/profiles",
    access: "owner",
    schema: PlexProfilesSchema,
    respond: () => plexProfiles(),
    samples: ["/admin/plex/profiles"],
  }),
  endpoint({
    path: "/admin/quality-guide",
    access: "owner",
    schema: QualityGuideStatusSchema,
    respond: () => qualityGuideStatus(),
    samples: ["/admin/quality-guide"],
  }),
  endpoint({
    path: "/admin/quality-guide/formats",
    access: "owner",
    schema: QualityGuideFormatCatalogSchema,
    respond: () => qualityGuideFormatCatalog(),
    samples: ["/admin/quality-guide/formats"],
  }),
  endpoint({
    method: "PUT",
    path: "/admin/profile-defaults/:kind",
    access: "owner",
    schema: CommandResultSchema,
    respond: () => ({ status: "completed" as const, version: 3 }),
    samples: [
      "/admin/profile-defaults/movie",
      "/admin/profile-defaults/series",
    ],
  }),
  endpoint({
    method: "POST",
    path: "/admin/profiles/:id/retire",
    access: "owner",
    schema: CommandResultSchema,
    respond: () => ({ status: "completed" as const }),
    samples: [`/admin/profiles/${PROFILE_IDS.moviesHd}/retire`],
  }),
  endpoint({
    path: "/admin/runtime",
    access: "owner",
    schema: RuntimeStateSchema,
    respond: () => ({
      mode: "active" as const,
      reason: null,
      recoveryEpoch: 1,
      version: 12,
      updatedAt: "2026-10-17T15:00:00.000Z",
    }),
    samples: ["/admin/runtime"],
  }),
  endpoint({
    method: "POST",
    path: "/admin/runtime",
    access: "owner",
    schema: RuntimeStateSchema,
    respond: () => ({
      mode: "paused" as const,
      reason: "Maintenance",
      recoveryEpoch: 1,
      version: 13,
      updatedAt: "2026-10-17T15:05:00.000Z",
    }),
    samples: ["/admin/runtime"],
  }),
  endpoint({
    path: "/manage/system",
    access: "owner",
    schema: SystemOverviewSchema,
    respond: () => ({
      runtime: {
        mode: "active" as const,
        reason: null,
        recoveryEpoch: 1,
        version: 12,
        updatedAt: "2026-10-17T15:00:00.000Z",
      },
      capacity: capacityView(),
      activeDownloadCount: activeDownloadsFixture().items.length,
      openIssueCount: 2,
      playbackCollector: {
        active: true,
        collectionStartedAt: "2026-09-01T00:00:00.000Z",
        observedAt: "2026-10-17T14:55:00.000Z",
        gap: null,
        heldUntil: null,
        rejectedAt: null,
        rejectedSessions: 0,
        version: 4,
      },
      retentionPolicy: {
        ...DEFAULT_STALE_LIBRARY_RULES,
        updatedAt: null,
      },
    }),
    samples: ["/manage/system"],
  }),
  endpoint({
    method: "POST",
    path: "/manage/library/scan",
    access: "owner",
    schema: LibraryScanSummarySchema,
    respond: () => ({
      scannedFiles: 142,
      adoptedMovies: 2,
      adoptedEpisodes: 6,
      updatedAssets: 1,
      removedFiles: 0,
      skippedFiles: [
        {
          relativePath: "Paper Harbor (2021)/Paper Harbor (2021).mkv",
          reason: "missing_tmdb_id",
        },
      ],
      errors: [],
    }),
    samples: ["/manage/library/scan"],
  }),
  endpoint({
    method: "POST",
    path: "/manage/watch-history/activate-collector",
    access: "owner",
    schema: CollectorActivationResultSchema,
    respond: () => ({
      collectionStartedAt: "2026-10-17T15:10:00.000Z",
      version: 5,
    }),
    samples: ["/manage/watch-history/activate-collector"],
  }),
  endpoint({
    method: "PUT",
    path: "/manage/retention/policy",
    access: "owner",
    schema: StaleLibraryRulesViewSchema,
    respond: () => ({
      ...DEFAULT_STALE_LIBRARY_RULES,
      updatedAt: "2026-10-17T15:10:00.000Z",
    }),
    samples: ["/manage/retention/policy"],
  }),
  endpoint({
    path: "/admin/subtitles/targets",
    access: "owner",
    schema: SubtitleTargetListSchema,
    respond: (request) => subtitleTargets(request.query.get("q") ?? ""),
    samples: ["/admin/subtitles/targets?q=", "/admin/subtitles/targets?q=dune"],
  }),
  endpoint({
    path: "/admin/numbering/series",
    access: "owner",
    schema: NumberingSeriesListSchema,
    respond: (request) => numberingSeries(request.query.get("q") ?? ""),
    samples: ["/admin/numbering/series?q=", "/admin/numbering/series?q=fri"],
  }),
  endpoint({
    path: "/admin/numbering/series/:id",
    access: "owner",
    schema: NumberingEpisodeListSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      return resolved?.item.kind === "series"
        ? numberingEpisodes(resolved.title)
        : null;
    },
    samples: [`/admin/numbering/series/${FEATURED.numbering.id}?offset=0`],
  }),
];

/** Library administration: the owner's pages and the data they share. */
export const OWNER_ENDPOINTS: readonly FixtureEndpoint[] = [
  ...shared,
  ...administration,
];
