import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ChevronRightIcon } from "lucide-react";
import { Link } from "react-router";
import { MediaDetailSchema, type MediaDetail } from "#shared/api.ts";
import type { MediaItem, MediaUser } from "#shared/contract.ts";
import { ApiError, readApi } from "#client/api.ts";
import { Notice } from "#client/components.tsx";
import { AVAILABILITY_COPY } from "#client/presentation/availability.ts";
import { classNames } from "#client/ui/class-names.ts";
import { StatePill } from "#client/ui/poster-card.tsx";
import { RowsSkeleton } from "#client/ui/skeleton.tsx";
import { ErrorState } from "#client/ui/states.tsx";
import { InteractiveSearchButton } from "./interactive-search.tsx";
import { ReportIssueButton } from "#client/issues/report-issue-sheet.tsx";
import styles from "./title.module.css";

const cx = classNames(styles);

/** The address of a library item's own page. */
export function mediaPath(id: string): string {
  return `/media/${encodeURIComponent(id)}`;
}

/** How a title page reads a library item. */
export function readMedia(id: string) {
  return readApi(mediaPath(id), MediaDetailSchema);
}

async function readSeason(id: string): Promise<QueryOutcome<MediaDetail>> {
  try {
    return { kind: "data", value: await readMedia(id) };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
}

/**
 * A season's episodes, each with where it stands in plain words and a link
 * to its own page, where it can be asked for by itself.
 */
export function EpisodeList({
  label,
  episodes,
  user,
}: {
  label: string;
  episodes: readonly MediaItem[];
  user?: MediaUser | undefined;
}) {
  if (episodes.length === 0) {
    return (
      <p className={cx("quiet")}>
        The catalog has not listed this season’s episodes yet.
      </p>
    );
  }
  return (
    <ul className={cx("rows")} aria-label={label}>
      {episodes.map((episode) => (
        <li className={cx("row")} key={episode.id}>
          <span className={cx("rowNumber")} aria-hidden="true">
            {episode.episodeNumber ?? ""}
          </span>
          <Link className={cx("rowLink")} to={mediaPath(episode.id)}>
            <span className="sr-only">
              {episode.episodeNumber === null
                ? ""
                : `Episode ${String(episode.episodeNumber)}: `}
            </span>
            {episode.title}
          </Link>
          {episode.catalogState === "pending" && (
            <span className={cx("quiet")}>Details still loading</span>
          )}
          <StatePill state={AVAILABILITY_COPY[episode.availability]} />
          {user !== undefined && (
            <>
              <ReportIssueButton
                user={user}
                label="Report"
                target={{
                  mediaId: episode.id,
                  title: episode.title,
                  kind: "episode",
                  seasonNumber: episode.seasonNumber,
                  episodeNumber: episode.episodeNumber,
                }}
              />
              <InteractiveSearchButton
                user={user}
                label="Search"
                target={{
                  mediaId: episode.id,
                  title: episode.title,
                  ...(episode.seasonNumber === null
                    ? {}
                    : { seasonNumber: episode.seasonNumber }),
                  ...(episode.episodeNumber === null
                    ? {}
                    : { episodeNumber: episode.episodeNumber }),
                }}
              />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** One season of a series: closed until asked for, then its episodes. */
function Season({
  season,
  user,
}: {
  season: MediaItem;
  user?: MediaUser | undefined;
}) {
  // The episodes are read the first time the season is opened.
  const [opened, setOpened] = useState(false);
  const query = useQuery({
    queryKey: ["media", season.id, "season"],
    enabled: opened,
    queryFn: () => readSeason(season.id),
  });
  const detail = Loaded.fromQueryOutcome(query);
  return (
    <li>
      <details
        className={cx("season")}
        onToggle={(event) => {
          if (event.currentTarget.open) setOpened(true);
        }}
      >
        <summary className={cx("seasonSummary")}>
          <ChevronRightIcon className={cx("chevron")} aria-hidden="true" />
          <span className={cx("seasonName")}>{season.title}</span>
          {season.catalogState === "pending" && (
            <span className={cx("quiet")}>Details still loading</span>
          )}
          <StatePill state={AVAILABILITY_COPY[season.availability]} />
        </summary>
        <div className={cx("seasonBody")}>
          <LoadingBlock
            values={{ detail }}
            fallback={
              <RowsSkeleton label={`Loading ${season.title}`} count={3} />
            }
            delayMs={0}
            minDurationMs={0}
            renderError={([{ error }]) => (
              <ErrorState
                error={
                  error instanceof Error
                    ? error
                    : new Error(Loaded.messageOf(error))
                }
                what={season.title}
                onRetry={() => {
                  void query.refetch();
                }}
              />
            )}
          >
            {({ detail: media }, meta) => (
              <>
                {meta.errors.length > 0 && (
                  <Notice>
                    The last refresh failed. Showing the last known episodes.
                  </Notice>
                )}
                <EpisodeList
                  label={`${season.title} episodes`}
                  episodes={media.children}
                  user={user}
                />
              </>
            )}
          </LoadingBlock>
          <p className={cx("seasonLink")}>
            <Link to={mediaPath(season.id)}>Open {season.title}</Link> to ask
            for it on its own.
          </p>
          {user !== undefined && (
            <>
              <ReportIssueButton
                user={user}
                label={`Report an issue (${season.title})`}
                target={{
                  mediaId: season.id,
                  title: season.title,
                  kind: "season",
                  seasonNumber: season.seasonNumber,
                }}
              />
              <InteractiveSearchButton
                user={user}
                label={`Interactive Search (${season.title})`}
                target={{
                  mediaId: season.id,
                  title: season.title,
                  ...(season.seasonNumber === null
                    ? {}
                    : { seasonNumber: season.seasonNumber }),
                }}
              />
            </>
          )}
        </div>
      </details>
    </li>
  );
}

/** A series' seasons, each opening onto its episodes. */
export function SeasonList({
  seasons,
  user,
}: {
  seasons: readonly MediaItem[];
  user?: MediaUser | undefined;
}) {
  return (
    <ul className={cx("seasons")}>
      {seasons.map((season) => (
        <Season key={season.id} season={season} user={user} />
      ))}
    </ul>
  );
}
