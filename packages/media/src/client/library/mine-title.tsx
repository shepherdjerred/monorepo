import { useState } from "react";
import { Link } from "react-router";
import type { MediaUser } from "#shared/contract.ts";
import { INTEREST_ACTION_NAMES } from "#shared/household/names.ts";
import { stuckSentence } from "#shared/loud-failures/stuck.ts";
import {
  InterestControls,
  useInterestChange,
} from "#client/household/interests.tsx";
import { formatStorageBytes } from "#client/manage/system/storage-card.tsx";
import { AVAILABILITY_COPY } from "#client/presentation/availability.ts";
import type { Copy } from "#client/presentation/copy.ts";
import {
  INTEREST_STATE_COPY,
  REQUEST_KEEPING_COPY,
} from "#client/presentation/interest.ts";
import {
  IMPORT_BLOCK_REASON,
  IMPORT_PROGRESS_COPY,
  wantedCopy,
} from "#client/presentation/progress.ts";
import {
  ASKED_FOR_COPY,
  REQUEST_CANCELLED,
  subtitlesPhrase,
} from "#client/presentation/request.ts";
import { ListedTargets } from "#client/target-controls/listed.tsx";
import { RequestProtection } from "#client/target-controls/protection.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Poster } from "#client/ui/poster.tsx";
import { StatePill } from "#client/ui/poster-card.tsx";
import styles from "./library.module.css";
import {
  awaitsAnswer,
  releasedInterest,
  type Interest,
  type MineAsk,
  type MineTitle,
  type Request,
} from "./mine-model.ts";

const cx = classNames(styles);

function asked(request: Request): string | null {
  return ASKED_FOR_COPY[request.media.kind](request.media, {
    future: request.includeFutureEpisodes,
    onlyNew: request.newEpisodesFrom !== null,
    specials: request.includeSpecials,
  });
}

function what(ask: MineAsk): string | null {
  const { request, interest } = ask;
  if (request !== null) return asked(request);
  if (interest !== null) return interest.title;
  throw new Error("An ask with nothing asked");
}

function stateOf(ask: MineAsk): Copy {
  const { request, interest } = ask;
  if (request?.active === false) {
    return REQUEST_CANCELLED;
  }
  if (interest !== null && releasedInterest(interest)) {
    return INTEREST_STATE_COPY[interest.interestState];
  }
  if (request === null) return INTEREST_STATE_COPY.following;
  if (request.importProgress !== undefined)
    return IMPORT_PROGRESS_COPY[request.importProgress.state];
  if (request.media.availability === "wanted")
    return wantedCopy(request.airing);
  return AVAILABILITY_COPY[request.media.availability];
}

function blockedReasonOf(request: Request | null): string | null {
  if (request === null) return null;
  if (request.importProgress?.state === "blocked")
    return IMPORT_BLOCK_REASON[request.importProgress.reason];
  return request.stuck === undefined
    ? null
    : stuckSentence(request.stuck.reason);
}

function QuickDoneButton({
  user,
  interest,
}: {
  user: MediaUser;
  interest: Interest;
}) {
  const change = useInterestChange(user, interest);
  return (
    <button
      type="button"
      className="button subtle"
      disabled={change.isPending}
      onClick={() => {
        change.mutate("finished");
      }}
    >
      {INTEREST_ACTION_NAMES.finished}
    </button>
  );
}

function AskHeader({ user, ask }: { user: MediaUser; ask: MineAsk }) {
  const { request, interest } = ask;
  const label = what(ask);
  const showQuickDone =
    interest !== null &&
    interest.userId === user.id &&
    interest.keepingPolicy === "temporary" &&
    interest.interestState === "following";
  const showViewingStatus =
    interest !== null &&
    !releasedInterest(interest) &&
    request?.active !== false;
  return (
    <div className={cx("askHead")}>
      {label !== null && <p className={cx("askWhat")}>{label}</p>}
      <StatePill state={stateOf(ask)} />
      {interest !== null && (
        <StatePill
          state={{
            label: REQUEST_KEEPING_COPY[interest.keepingPolicy],
            tone: interest.keepingPolicy === "keep" ? "ok" : "neutral",
          }}
        />
      )}
      {showViewingStatus && (
        <StatePill state={INTEREST_STATE_COPY[interest.interestState]} />
      )}
      {showQuickDone && <QuickDoneButton user={user} interest={interest} />}
    </div>
  );
}

function Ask({
  user,
  ask,
  name,
  open,
  downloadText,
}: {
  user: MediaUser;
  ask: MineAsk;
  /** The title the ask belongs to, to tell one ask's controls from another's. */
  name: string;
  /** Whether the controls start open: something here wants an answer. */
  open: boolean;
  /** Live download % and ETA text when actively downloading. */
  downloadText: string | null;
}) {
  const { request, interest } = ask;
  const subtitles =
    request === null ? null : subtitlesPhrase(request.subtitleLanguages);
  const blockedReason = blockedReasonOf(request);

  return (
    <div className={cx("ask")}>
      <AskHeader user={user} ask={ask} />
      {downloadText !== null && (
        <p className={cx("rowDetail")}>{downloadText}</p>
      )}
      {blockedReason !== null && (
        <p className={cx("rowDetail")}>{blockedReason}</p>
      )}
      {ask.userId !== null && ask.userId !== user.id && (
        <p className={cx("rowDetail")}>Another member asked for this.</p>
      )}
      {subtitles !== null && <p className={cx("rowDetail")}>{subtitles}</p>}
      {request?.media.catalogState === "pending" && (
        <p className={cx("rowDetail")}>
          Episode details are still arriving; what this covers fills in as they
          do.
        </p>
      )}
      <details className={cx("askControls")} open={open ? true : undefined}>
        <summary>
          Manage this request<span className="sr-only"> for {name}</span>
        </summary>
        {interest !== null && (
          <InterestControls user={user} interest={interest} />
        )}
        {request !== null && (
          <RequestProtection user={user} request={request} quiet />
        )}
      </details>
    </div>
  );
}

/**
 * Season-level summary of covered requests. Hides individual episode noise
 * behind one row per season.
 */
function CoveredSeasons({
  user,
  title,
}: {
  user: MediaUser;
  title: MineTitle;
}) {
  const alone = title.asks.length === 0;
  const [open, setOpen] = useState(alone);
  const seasonCount = title.seasons.length;
  const readySeasons = title.seasons.filter(
    (season) =>
      season.totalCount > 0 && season.readyCount === season.totalCount,
  ).length;
  const summaryLabel =
    seasonCount === 1
      ? "1 season"
      : readySeasons === seasonCount
        ? `${String(seasonCount)} seasons`
        : `${String(readySeasons)} of ${String(seasonCount)} seasons ready`;

  return (
    <details
      className={cx("partsList")}
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>{summaryLabel}</summary>
      {open && (
        <ListedTargets
          mediaIds={title.seasons.flatMap((season) =>
            season.seasonRequest === null ? [] : [season.seasonRequest.mediaId],
          )}
        >
          <ul>
            {title.seasons.map((season) => {
              const allReady =
                season.totalCount > 0 &&
                season.readyCount === season.totalCount;
              const pill: Copy = allReady
                ? AVAILABILITY_COPY.available
                : season.seasonRequest !== null && !season.seasonRequest.active
                  ? REQUEST_CANCELLED
                  : season.totalCount > 1 && season.readyCount > 0
                    ? {
                        label: `${String(season.readyCount)} of ${String(season.totalCount)} episodes`,
                        tone: "progress",
                      }
                    : season.seasonRequest?.media.availability === "wanted"
                      ? wantedCopy(season.seasonRequest.airing)
                      : AVAILABILITY_COPY[
                          season.seasonRequest?.media.availability ?? "wanted"
                        ];
              return (
                <li className={cx("part")} key={season.seasonNumber}>
                  <div>
                    <p className={cx("partName")}>{season.label}</p>
                    <p className={cx("entryState")}>
                      <StatePill state={pill} />
                    </p>
                  </div>
                  {season.seasonRequest !== null && (
                    <RequestProtection
                      user={user}
                      request={season.seasonRequest}
                      quiet
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </ListedTargets>
      )}
    </details>
  );
}

/** Brings the entry an emailed link names into view, once, when it appears. */
function reveal(entry: HTMLLIElement | null) {
  if (entry === null) return;
  // After the router has restored the page's own scroll position.
  globalThis.requestAnimationFrame(() => {
    entry.scrollIntoView({ block: "center" });
    entry.querySelector("a")?.focus({ preventScroll: true });
  });
}

/** One film or series and everything asked of it. */
export function MineTitleEntry({
  user,
  title,
  linkedRequestId,
}: {
  user: MediaUser;
  title: MineTitle;
  /**
   * The request a reminder's link names. The entry that holds it is scrolled
   * to and marked, with that request's controls open.
   */
  linkedRequestId: string | null;
}) {
  const highlighted =
    linkedRequestId !== null &&
    title.asks.some((ask) => ask.requestId === linkedRequestId);
  return (
    <li
      className={cx("entry")}
      data-highlighted={highlighted}
      ref={highlighted ? reveal : undefined}
    >
      <div className={cx("entryPoster")}>
        <Poster
          path={title.posterPath}
          title={title.name ?? "Film"}
          sizes="72px"
        />
      </div>
      <div className={`${cx("entryBody")} ${cx("entryWide")}`}>
        <h2 className={cx("entryTitle")}>
          {title.name === null ? (
            "A film you asked for"
          ) : (
            <Link to={`/media/${encodeURIComponent(title.rootMediaId)}`}>
              {title.name}
            </Link>
          )}
        </h2>
        {title.diskSizeBytes > 0 && (
          <p className={cx("rowDetail")}>
            {formatStorageBytes(BigInt(title.diskSizeBytes))} on disk
          </p>
        )}
        {title.needsAnswer && (
          <p className={cx("entryState")}>
            <StatePill state={{ label: "Still watching?", tone: "warn" }} />
          </p>
        )}
        {title.asks.map((ask, index) => (
          <Ask
            key={ask.requestId}
            user={user}
            ask={ask}
            name={title.name ?? "your request"}
            open={
              awaitsAnswer(ask.interest) || ask.requestId === linkedRequestId
            }
            downloadText={index === 0 ? (title.download?.text ?? null) : null}
          />
        ))}
        {title.seasons.length > 0 && (
          <CoveredSeasons user={user} title={title} />
        )}
      </div>
    </li>
  );
}
