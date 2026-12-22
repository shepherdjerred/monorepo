import { memberDetail } from "#infrastructure/visibility/member-detail.ts";
import { MediaDetailSchema, ReleaseListSchema } from "#shared/api.ts";
import {
  InteractiveGrabResponseSchema,
  InteractiveSearchResponseSchema,
} from "#shared/interactive-search/contract.ts";
import { MediaIssueSummarySchema } from "#shared/issues/contract.ts";
import {
  DEFAULT_TARGET_BATCH_LIMIT,
  DefaultTargetBatchIdsSchema,
  DefaultTargetBatchSchema,
  batchAnswers,
} from "#shared/editions/target-batch.ts";
import { DefaultTargetViewSchema } from "#shared/editions/target-view.ts";
import {
  endpoint,
  type FixtureEndpoint,
  type FixtureRequest,
} from "#testing/fixture-api/endpoint.ts";
import {
  defaultTarget,
  defaultTargetBatch,
  mediaDetail,
} from "#testing/fixture-api/fixtures/media-detail.ts";
import {
  interactiveGrabFixture,
  interactiveSearchFixture,
} from "#testing/fixture-api/fixtures/interactive-search.ts";
import { createIssueFixture } from "#testing/fixture-api/fixtures/issues.ts";
import { releaseList } from "#testing/fixture-api/fixtures/releases.ts";
import {
  AIRING_EPISODES,
  FEATURED,
  TITLES,
  episodeId,
  resolveMedia,
  seasonId,
  titleNamed,
} from "#testing/fixture-api/fixtures/titles.ts";

/** A rejected `ids` query is the caller's error: the router answers it 400. */
function batchIds(request: FixtureRequest): string[] {
  return DefaultTargetBatchIdsSchema.parse(request.query.get("ids"));
}

/** Shaped like a title's id; no fixture title has it. */
const UNKNOWN_MEDIA_ID = "00000002-0000-4000-8000-00000000ffff";

/** Every title, plus seasons and episodes in each state a page can show. */
const MEDIA_IDS: readonly string[] = [
  ...TITLES.map((title) => title.id),
  seasonId(FEATURED.series, 1),
  seasonId(FEATURED.series, 2),
  seasonId(titleNamed("The Bear"), 4),
  episodeId(FEATURED.series, 1, 3),
  ...AIRING_EPISODES.map((airing) =>
    episodeId(airing.title, airing.season, airing.episode),
  ),
];

/** The title page and every secondary read it makes. */
export const MEDIA_ENDPOINTS: readonly FixtureEndpoint[] = [
  endpoint({
    path: "/media/:id",
    schema: MediaDetailSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      if (resolved === null) {
        return null;
      }
      const detail = mediaDetail(resolved, request.persona);
      if (
        request.scenario === "movie-import-blocked" &&
        request.persona === "owner" &&
        resolved.item.id === FEATURED.movie.id
      ) {
        detail.importProgress = {
          state: "blocked",
          reason: "staging_conflict",
        };
        detail.visibility.playback.upgradeInProgress = false;
        const [attempt] = detail.visibility.attempts;
        const transfer = detail.visibility.torrents.find(
          (torrent) => torrent.id === attempt?.torrentId,
        );
        if (attempt === undefined || transfer === undefined)
          throw new Error("Blocked movie fixture has no upgrade transfer");
        attempt.state = "validating";
        transfer.state = "seeding";
        transfer.progress = 1;
        if (transfer.diagnostics !== null)
          transfer.diagnostics.obligation = null;
      }
      // Anyone but the owner reads the server's own member projection.
      return request.persona === "owner"
        ? detail
        : memberDetail(MediaDetailSchema.parse(detail));
    },
    samples: MEDIA_IDS.map((id) => `/media/${id}`),
  }),
  endpoint({
    path: "/media/:id/releases",
    schema: ReleaseListSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      if (resolved === null) {
        return null;
      }
      // Release candidates are owner data; a member's read succeeds, empty.
      return request.persona === "owner" ? releaseList(resolved) : [];
    },
    samples: MEDIA_IDS.map((id) => `/media/${id}/releases`),
  }),
  endpoint({
    method: "POST",
    path: "/media/:id/releases/search",
    access: "owner",
    schema: InteractiveSearchResponseSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      return resolved === null ? null : interactiveSearchFixture(resolved);
    },
    samples: [
      `/media/${FEATURED.movie.id}/releases/search`,
      `/media/${episodeId(FEATURED.series, 1, 3)}/releases/search`,
    ],
  }),
  endpoint({
    method: "POST",
    path: "/media/:id/releases/grab",
    access: "owner",
    schema: InteractiveGrabResponseSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      return resolved === null
        ? null
        : interactiveGrabFixture(resolved.title.index);
    },
    samples: [`/media/${FEATURED.movie.id}/releases/grab`],
  }),
  endpoint({
    method: "POST",
    path: "/media/:id/issues",
    schema: MediaIssueSummarySchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      return resolved === null
        ? null
        : createIssueFixture(resolved, request.persona);
    },
    samples: [
      `/media/${FEATURED.movie.id}/issues`,
      `/media/${episodeId(FEATURED.series, 1, 3)}/issues`,
    ],
  }),
  endpoint({
    path: "/media/:id/targets/default",
    schema: DefaultTargetViewSchema,
    respond: (request) => {
      const resolved = resolveMedia(request.param("id"));
      return resolved === null
        ? null
        : defaultTarget(resolved, request.persona);
    },
    samples: MEDIA_IDS.map((id) => `/media/${id}/targets/default`),
  }),
  endpoint({
    path: "/targets/default",
    schema: DefaultTargetBatchSchema,
    respond: (request) =>
      defaultTargetBatch(batchIds(request), request.persona),
    belongsToRequest: (batch, request) =>
      batchAnswers(batch, batchIds(request)),
    samples: [
      `/targets/default?ids=${MEDIA_IDS.slice(0, DEFAULT_TARGET_BATCH_LIMIT).join(",")}`,
      `/targets/default?ids=${MEDIA_IDS.slice(DEFAULT_TARGET_BATCH_LIMIT).join(",")}`,
      // A repeated title and one the library does not hold.
      `/targets/default?ids=${[FEATURED.movie.id, UNKNOWN_MEDIA_ID, FEATURED.movie.id].join(",")}`,
    ],
  }),
];
