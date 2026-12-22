import type { z } from "zod";
import {
  ListMediaIssuesQuerySchema,
  type MediaIssueDetailSchema,
  type MediaIssueListResponseSchema,
  type MediaIssueSummarySchema,
} from "#shared/issues/contract.ts";
import {
  ALEX,
  MEMBER,
  OWNER,
  type Persona,
} from "#testing/fixture-api/personas.ts";
import { FixtureFailure } from "#testing/fixture-api/scenario.ts";
import {
  DAY,
  HOUR,
  MINUTE,
  ago,
  fixtureId,
} from "#testing/fixture-api/support.ts";
import { FEATURED, episodeId, type ResolvedMedia } from "./titles.ts";

type IssueSummary = z.input<typeof MediaIssueSummarySchema>;
type IssueDetail = z.input<typeof MediaIssueDetailSchema>;
type IssueList = z.input<typeof MediaIssueListResponseSchema>;

export const ISSUE_IDS = {
  memberSubtitles: fixtureId(9, 1001),
  memberResolvedQuality: fixtureId(9, 1002),
  alexStuckDownload: fixtureId(9, 1003),
} as const;

function makeActor(user: typeof OWNER) {
  return { id: user.id, displayName: user.displayName, role: user.role };
}

const FIXTURE_ISSUES: readonly IssueDetail[] = [
  {
    id: ISSUE_IDS.memberSubtitles,
    mediaId: episodeId(FEATURED.series, 1, 3),
    mediaTitle: "In Perpetuity",
    mediaKind: "episode",
    mediaYear: FEATURED.series.year,
    rootMediaId: FEATURED.series.id,
    rootTitle: FEATURED.series.title,
    reporter: { id: MEMBER.id, displayName: MEMBER.displayName },
    category: "subtitles",
    state: "triaging",
    seasonNumber: 1,
    episodeNumber: 3,
    description:
      "English subtitles lag by about 2.5 seconds starting after the intro sequence.",
    ownerNote: "Checking alternate OpenSubtitles sync candidates.",
    resolutionSummary: null,
    createdAt: ago(3 * HOUR),
    updatedAt: ago(45 * MINUTE),
    resolvedAt: null,
    eventCount: 2,
    events: [
      {
        id: fixtureId(9, 2001),
        issueId: ISSUE_IDS.memberSubtitles,
        kind: "created",
        fromState: null,
        toState: "open",
        note: "English subtitles lag by about 2.5 seconds starting after the intro sequence.",
        metadata: null,
        createdAt: ago(3 * HOUR),
        actor: makeActor(MEMBER),
      },
      {
        id: fixtureId(9, 2002),
        issueId: ISSUE_IDS.memberSubtitles,
        kind: "state_changed",
        fromState: "open",
        toState: "triaging",
        note: "Checking alternate OpenSubtitles sync candidates.",
        metadata: null,
        createdAt: ago(45 * MINUTE),
        actor: makeActor(OWNER),
      },
    ],
    snapshot: {
      schemaVersion: 1,
      capturedAt: ago(3 * HOUR),
      target: {
        mediaId: episodeId(FEATURED.series, 1, 3),
        kind: "episode",
        title: "In Perpetuity",
        year: FEATURED.series.year,
        tmdbId: 3_321_991,
        availability: "available",
        parentId: FEATURED.series.id,
        seasonNumber: 1,
        episodeNumber: 3,
        reportedSeasonNumber: 1,
        reportedEpisodeNumber: 3,
      },
      intent: {
        edition: "default",
        variant: null,
        plexEditionLabel: null,
        upgradeLocked: false,
        availability: "available",
        monitoring: true,
        desiredPresence: true,
        profileName: "TV 2160p WEB",
      },
      assets: [
        {
          id: fixtureId(9, 3001),
          path: "/media/tv/Severance (2022)/Season 01/Severance - S01E03 - In Perpetuity.mkv",
          state: "published",
          sizeBytes: 4_831_838_208,
          variant: null,
          plexEditionLabel: null,
          upgradeLocked: false,
          plexPublishedAt: ago(2 * DAY),
          properties: {
            videoCodec: "hevc",
            resolution: "2160p",
            audio: "eac3",
          },
        },
      ],
      subtitles: [
        {
          id: fixtureId(9, 4001),
          assetId: fixtureId(9, 3001),
          language: "en",
          providerId: "opensubtitles",
          state: "installed",
          qualityStatus: "unverified",
          storageKind: "sidecar",
          path: "/media/tv/Severance (2022)/Season 01/Severance - S01E03 - In Perpetuity.en.srt",
          forced: false,
          hearingImpaired: false,
          codec: "subrip",
        },
      ],
      attempts: [],
      plexBindings: [
        {
          id: fixtureId(9, 5001),
          serverMachineId: "plex-fixture-server",
          sectionKey: "2",
          ratingKey: "88412",
          partKey: "/library/parts/99412/file.mkv",
          filePath:
            "/media/tv/Severance (2022)/Season 01/Severance - S01E03 - In Perpetuity.mkv",
          assetId: fixtureId(9, 3001),
          verifiedAt: ago(1 * DAY),
        },
      ],
      recentOperations: [],
    },
  },
  {
    id: ISSUE_IDS.memberResolvedQuality,
    mediaId: FEATURED.movie.id,
    mediaTitle: FEATURED.movie.title,
    mediaKind: "movie",
    mediaYear: FEATURED.movie.year,
    rootMediaId: FEATURED.movie.id,
    rootTitle: FEATURED.movie.title,
    reporter: { id: MEMBER.id, displayName: MEMBER.displayName },
    category: "quality",
    state: "resolved",
    seasonNumber: null,
    episodeNumber: null,
    description:
      "Dark desert scenes had heavy macroblocking on the 1080p web release.",
    ownerNote: "Replaced with the 2160p Remux release from PrivateHD.",
    resolutionSummary:
      "Grabbed 2160p Remux release via Interactive Search and locked upgrades.",
    createdAt: ago(3 * DAY),
    updatedAt: ago(2 * DAY),
    resolvedAt: ago(2 * DAY),
    eventCount: 2,
    events: [
      {
        id: fixtureId(9, 2003),
        issueId: ISSUE_IDS.memberResolvedQuality,
        kind: "created",
        fromState: null,
        toState: "open",
        note: "Dark desert scenes had heavy macroblocking on the 1080p web release.",
        metadata: null,
        createdAt: ago(3 * DAY),
        actor: makeActor(MEMBER),
      },
      {
        id: fixtureId(9, 2004),
        issueId: ISSUE_IDS.memberResolvedQuality,
        kind: "state_changed",
        fromState: "open",
        toState: "resolved",
        note: "Replaced with the 2160p Remux release from PrivateHD.",
        metadata: {
          resolutionSummary:
            "Grabbed 2160p Remux release via Interactive Search and locked upgrades.",
        },
        createdAt: ago(2 * DAY),
        actor: makeActor(OWNER),
      },
    ],
    snapshot: {
      schemaVersion: 1,
      capturedAt: ago(3 * DAY),
      target: {
        mediaId: FEATURED.movie.id,
        kind: "movie",
        title: FEATURED.movie.title,
        year: FEATURED.movie.year,
        tmdbId: FEATURED.movie.tmdbId,
        availability: "available",
        parentId: null,
        seasonNumber: null,
        episodeNumber: null,
        reportedSeasonNumber: null,
        reportedEpisodeNumber: null,
      },
      intent: {
        edition: "default",
        variant: "IMAX",
        plexEditionLabel: "IMAX",
        upgradeLocked: true,
        availability: "available",
        monitoring: true,
        desiredPresence: true,
        profileName: "HD-2160p Remux",
      },
      assets: [],
      subtitles: [],
      attempts: [],
      plexBindings: [],
      recentOperations: [],
    },
  },
  {
    id: ISSUE_IDS.alexStuckDownload,
    mediaId: FEATURED.series.id,
    mediaTitle: FEATURED.series.title,
    mediaKind: "series",
    mediaYear: FEATURED.series.year,
    rootMediaId: FEATURED.series.id,
    rootTitle: FEATURED.series.title,
    reporter: { id: ALEX.id, displayName: ALEX.displayName },
    category: "stuck_download",
    state: "open",
    seasonNumber: 2,
    episodeNumber: null,
    description: "Season 2 has been stuck at 12% downloading since yesterday.",
    ownerNote: null,
    resolutionSummary: null,
    createdAt: ago(6 * HOUR),
    updatedAt: ago(6 * HOUR),
    resolvedAt: null,
    eventCount: 1,
    events: [
      {
        id: fixtureId(9, 2005),
        issueId: ISSUE_IDS.alexStuckDownload,
        kind: "created",
        fromState: null,
        toState: "open",
        note: "Season 2 has been stuck at 12% downloading since yesterday.",
        metadata: null,
        createdAt: ago(6 * HOUR),
        actor: makeActor(ALEX),
      },
    ],
    snapshot: {
      schemaVersion: 1,
      capturedAt: ago(6 * HOUR),
      target: {
        mediaId: FEATURED.series.id,
        kind: "series",
        title: FEATURED.series.title,
        year: FEATURED.series.year,
        tmdbId: FEATURED.series.tmdbId,
        availability: "downloading",
        parentId: null,
        seasonNumber: null,
        episodeNumber: null,
        reportedSeasonNumber: 2,
        reportedEpisodeNumber: null,
      },
      intent: null,
      assets: [],
      subtitles: [],
      attempts: [],
      plexBindings: [],
      recentOperations: [],
    },
  },
];

function toSummary(detail: IssueDetail): IssueSummary {
  const { events: _events, snapshot: _snapshot, ...summary } = detail;
  return summary;
}

function nonEmptyParam(value: string | null): string | undefined {
  return value !== null && value.length > 0 ? value : undefined;
}

export function issueListFixture(
  query: URLSearchParams,
  persona: Persona,
): IssueList {
  const parsed = ListMediaIssuesQuerySchema.parse({
    state: nonEmptyParam(query.get("state")),
    category: nonEmptyParam(query.get("category")),
    mediaId: nonEmptyParam(query.get("mediaId")),
    scope: nonEmptyParam(query.get("scope")),
  });
  if (persona !== "owner" && parsed.scope === "all") {
    throw new FixtureFailure(
      403,
      "forbidden",
      "Viewing all household issues requires the owner role",
    );
  }
  const effectiveScope = persona === "owner" ? (parsed.scope ?? "all") : "mine";
  const currentUserId = persona === "owner" ? OWNER.id : MEMBER.id;
  const items = FIXTURE_ISSUES.filter((issue) => {
    if (effectiveScope === "mine" && issue.reporter.id !== currentUserId) {
      return false;
    }
    if (parsed.category !== undefined && issue.category !== parsed.category) {
      return false;
    }
    if (parsed.mediaId !== undefined && issue.mediaId !== parsed.mediaId) {
      return false;
    }
    if (parsed.state === "active") {
      return (
        issue.state === "open" ||
        issue.state === "acknowledged" ||
        issue.state === "triaging"
      );
    }
    if (
      parsed.state !== undefined &&
      parsed.state !== "all" &&
      issue.state !== parsed.state
    ) {
      return false;
    }
    return true;
  }).map((issue) => toSummary(issue));
  return { items };
}

export function issueDetailFixture(
  issueId: string,
  persona: Persona,
): IssueDetail | null {
  const found = FIXTURE_ISSUES.find((issue) => issue.id === issueId);
  if (found === undefined) return null;
  if (persona !== "owner" && found.reporter.id !== MEMBER.id) {
    throw new FixtureFailure(
      403,
      "forbidden",
      "You do not have access to this issue",
    );
  }
  return persona === "owner" ? found : { ...found, snapshot: null };
}

export function createIssueFixture(
  resolved: ResolvedMedia,
  persona: Persona,
): IssueSummary {
  const reporter = persona === "owner" ? OWNER : MEMBER;
  const now = ago(1 * MINUTE);
  return {
    id: fixtureId(9, 9000 + resolved.title.index),
    mediaId: resolved.item.id,
    mediaTitle: resolved.item.title,
    mediaKind: resolved.item.kind,
    mediaYear: resolved.item.year,
    rootMediaId: resolved.title.id,
    rootTitle: resolved.title.title,
    reporter: { id: reporter.id, displayName: reporter.displayName },
    category: "quality",
    state: "open",
    seasonNumber: resolved.item.seasonNumber,
    episodeNumber: resolved.item.episodeNumber,
    description: "Fixture issue report submitted for verification.",
    ownerNote: null,
    resolutionSummary: null,
    createdAt: now,
    updatedAt: now,
    resolvedAt: null,
    eventCount: 1,
  };
}
