import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import type { MediaDetail } from "#shared/api.ts";
import type { MediaUser } from "#shared/contract.ts";
import type { DefaultTargetView } from "#shared/editions/target-view.ts";
import { runtimeLabel } from "#client/presentation/state-phrase.ts";
import type { SheetSubject } from "#client/request-sheet/form.ts";
import { classNames } from "#client/ui/class-names.ts";
import { Segmented } from "#client/ui/segmented.tsx";
import { RowsSkeleton } from "#client/ui/skeleton.tsx";
import { TitleActionBar } from "./actions.tsx";
import { BackLink } from "./back.tsx";
import { useTelevisionRunner } from "./commands.tsx";
import { TITLE_KIND_COPY, downloadProgress, titleState } from "./copy.ts";
import { televisionFacts } from "./facts.ts";
import { Files } from "./files.tsx";
import { Hero } from "./hero.tsx";
import {
  Facts,
  Section,
  householdFacts,
  householdNotes,
  selfAsFollower,
  type Fact,
} from "./household.tsx";
import { useTitleRunner } from "./household-commands.ts";
import { EpisodeList, SeasonList, mediaPath, readMedia } from "./seasons.tsx";
import { TitleOwnerControls } from "./owner-controls.tsx";
import { ReportIssueButton } from "#client/issues/report-issue-sheet.tsx";
import { WatchedBadge } from "#client/watched/badge.tsx";
import { VariantBadge } from "./variant-picker.tsx";
import styles from "./title.module.css";

const cx = classNames(styles);

/** The owner's tools arrive only when the owner opens them. */
const ManageTitle = queryComponent(
  "media:manage-title",
  async () => {
    const { ManageTitle: Manage } = await import("./manage/manage-title.tsx");
    return { default: Manage };
  },
  () => <RowsSkeleton label="Loading the owner’s tools" />,
);

type TitleProps = {
  user: MediaUser;
  media: MediaDetail;
  /** The versions commands are sent against, with full access to the title. */
  context: Extract<DefaultTargetView, { access: "detail" }>;
  onRefresh: () => void;
};

/** The series a season or an episode belongs to; undefined for a title itself. */
function useSeries(media: MediaDetail) {
  const part = media.rootMediaId !== media.id;
  const series = useQuery({
    queryKey: ["media", media.rootMediaId],
    enabled: part,
    queryFn: () => readMedia(media.rootMediaId),
  });
  return part
    ? { id: media.rootMediaId, title: series.data?.title }
    : undefined;
}

/** A season or episode links up to its series, and an episode to its season. */
function trailOf(
  media: MediaDetail,
  series: ReturnType<typeof useSeries>,
): ReactNode {
  if (series === undefined) return undefined;
  return (
    <>
      <Link to={mediaPath(series.id)}>{series.title ?? "The series"}</Link>
      {media.kind === "episode" &&
        media.parentId !== null &&
        media.seasonNumber !== null && (
          <Link to={mediaPath(media.parentId)}>
            Season {media.seasonNumber}
          </Link>
        )}
    </>
  );
}

function plural(count: number, one: string): string {
  return `${String(count)} ${count === 1 ? one : `${one}s`}`;
}

/**
 * What kind of thing the title is, when it is from, and for a film or an
 * episode how long it runs. A series and a season have no length of their own.
 */
function metaOf(media: MediaDetail): string[] {
  const year = media.year === null ? [] : [String(media.year)];
  const runtime =
    media.runtimeMinutes === null ? [] : [runtimeLabel(media.runtimeMinutes)];
  switch (media.kind) {
    case "movie": {
      return [TITLE_KIND_COPY.movie, ...year, ...runtime];
    }
    case "series": {
      return [
        TITLE_KIND_COPY.series,
        ...year,
        ...(media.children.length === 0
          ? []
          : [plural(media.children.length, "season")]),
      ];
    }
    case "season": {
      return [plural(media.children.length, "episode"), ...year];
    }
    case "episode": {
      return [
        ...(media.seasonNumber === null || media.episodeNumber === null
          ? [TITLE_KIND_COPY.episode]
          : [
              `Season ${String(media.seasonNumber)}, episode ${String(media.episodeNumber)}`,
            ]),
        ...year,
        ...runtime,
      ];
    }
  }
}

/** What a member needs to know while a title is on its way or changing. */
function Progress({ media }: { media: MediaDetail }) {
  const progress = downloadProgress(media.visibility);
  const { playback } = media.visibility;
  return (
    <>
      {media.catalogState === "pending" && (
        <p className={cx("notice")} role="status">
          Episode details are still loading. You can request this series now;
          its episodes are included as the catalog fills in.
        </p>
      )}
      {progress !== null && (
        <p className={cx("download")}>
          <progress max={1} value={progress} aria-label="Download progress" />
          {Math.floor(progress * 100)}% downloaded
        </p>
      )}
      {playback.playable && playback.upgradeInProgress && (
        <p className={cx("quiet")}>
          A better copy is on the way. This one keeps playing until it arrives.
        </p>
      )}
    </>
  );
}

/**
 * The frame every household title shares: the way back, the hero with its
 * actions, and for the owner the switch between the page a member sees and
 * the Manage view.
 */
function TitleFrame({
  user,
  media,
  context,
  onRefresh,
  series,
  actions,
  children,
}: TitleProps & {
  series: ReturnType<typeof useSeries>;
  actions: ReactNode;
  children: ReactNode;
}) {
  const [params] = useSearchParams();
  const owner = user.role === "owner";
  const managing = owner && params.get("view") === "manage";
  // The details and the command versions are two reads; when they disagree
  // the title changed between them and nothing may be sent until both agree.
  const paired = media.version === context.expected.mediaVersion;
  const availability = titleState(media);
  return (
    <>
      <BackLink />
      <Hero
        title={media.title}
        artwork={media.artwork}
        trail={trailOf(media, series)}
        meta={metaOf(media)}
        state={availability}
        overview={media.overview}
      >
        <VariantBadge
          variant={media.intent?.variant ?? null}
          plexEditionLabel={media.intent?.plexEditionLabel ?? null}
        />
        {media.viewerWatch != null && (
          <WatchedBadge
            watch={media.viewerWatch}
            kind={media.kind === "movie" ? "movie" : "series"}
            onDisk={
              media.availability === "available" ||
              media.visibility.playback.playable
            }
          />
        )}
        <Progress media={media} />
        {!paired && (
          <div className={cx("notice")} role="status">
            <p>
              This title changed while its details were loading. Refresh before
              choosing an action.
            </p>
            <button className="button" type="button" onClick={onRefresh}>
              Refresh title
            </button>
          </div>
        )}
        <div inert={!paired}>
          {actions}
          <ReportIssueButton
            user={user}
            target={{
              mediaId: media.id,
              title: media.title,
              kind: media.kind,
              seasonNumber: media.seasonNumber,
              episodeNumber: media.episodeNumber,
              ...(media.kind === "series"
                ? {
                    seasons: media.children.flatMap((season) =>
                      season.seasonNumber === null
                        ? []
                        : [
                            {
                              seasonNumber: season.seasonNumber,
                              title: season.title,
                            },
                          ],
                    ),
                  }
                : {}),
            }}
            disabled={!paired}
          />
          <TitleOwnerControls user={user} media={media} disabled={!paired} />
        </div>
      </Hero>
      {owner && (
        <div className={cx("views")}>
          <Segmented
            label="Title views"
            marks="true"
            segments={[
              { to: { search: "" }, label: "Overview", current: !managing },
              {
                to: { search: "?view=manage" },
                label: "Manage",
                current: managing,
              },
            ]}
          />
        </div>
      )}
      {managing ? (
        <ManageTitle
          user={user}
          media={media}
          context={context}
          paired={paired}
        />
      ) : (
        children
      )}
    </>
  );
}

function Household({
  user,
  media,
  self,
  more = [],
}: {
  user: MediaUser;
  media: MediaDetail;
  /** The reader as a follower; null when they do not follow the title. */
  self: string | null;
  /** Facts only this kind of title has. */
  more?: readonly Fact[];
}) {
  return (
    <Section title="In the library">
      <Facts facts={[...householdFacts(media, user, self), ...more]} />
      {householdNotes(media, user).map((note) => (
        <p className={cx("householdNote")} key={note}>
          {note}
        </p>
      ))}
    </Section>
  );
}

/** The page of a film, series, season or episode the household has. */
export function LibraryTitle(props: TitleProps) {
  const { user, media, context } = props;
  const runner = useTitleRunner(
    user,
    media,
    useTelevisionRunner(user, context),
  );
  const series = useSeries(media);
  const facts = televisionFacts(media, context, user);
  // A season or episode is asked for by name: "Severance, Season 2".
  const title =
    series?.title === undefined
      ? media.title
      : `${series.title}, ${media.title}`;
  const target = { mediaId: media.id };
  const subjectMeta = { catalog: media.catalog, year: media.year };
  const subject: SheetSubject =
    media.kind === "movie"
      ? { kind: "movie", title: media.title, target, ...subjectMeta }
      : media.kind === "series"
        ? {
            kind: "series",
            title,
            target,
            ...subjectMeta,
            seasons: media.children.flatMap((season) =>
              season.seasonNumber === null
                ? []
                : [
                    {
                      seasonNumber: season.seasonNumber,
                      title: season.title,
                      episodeCount: null,
                    },
                  ],
            ),
          }
        : media.kind === "season"
          ? {
              kind: "season",
              seasonNumber: media.seasonNumber,
              title,
              target,
              ...subjectMeta,
            }
          : { kind: "episode", title, target, ...subjectMeta };
  return (
    <TitleFrame
      {...props}
      series={series}
      actions={
        <TitleActionBar
          user={user}
          facts={facts}
          runner={runner}
          subject={subject}
          requestLabel={
            facts.following ? "Request for someone else" : "Request"
          }
        />
      }
    >
      <Household
        user={user}
        media={media}
        self={selfAsFollower(facts.following)}
        more={
          media.intent?.variant !== null &&
          media.intent?.variant !== undefined &&
          media.intent.variant.length > 0
            ? [{ term: "Variant", detail: media.intent.variant }]
            : []
        }
      />
      {media.kind === "series" && media.children.length > 0 && (
        <Section title="Seasons">
          <SeasonList seasons={media.children} user={user} />
        </Section>
      )}
      {media.kind === "season" && (
        <Section title="Episodes">
          <EpisodeList
            label={`${media.title} episodes`}
            episodes={media.children}
            user={user}
          />
        </Section>
      )}
      <Files media={media} />
    </TitleFrame>
  );
}
