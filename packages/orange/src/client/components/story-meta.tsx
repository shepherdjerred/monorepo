import { Link } from "@tanstack/react-router";
import {
  hnItemUrl,
  type StoryItem,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { UserBadge } from "./user-badge.tsx";

function formatCommentsLabel(descendants: number): string {
  if (descendants === 0) return "discuss";
  const noun = descendants === 1 ? "comment" : "comments";
  return `${String(descendants)} ${noun}`;
}

export function ExternalStoryLinks(props: {
  readonly itemId: number;
  readonly archiveHref: string | null;
  readonly hnLabel: string;
}) {
  return (
    <>
      {props.archiveHref !== null && (
        <>
          <span aria-hidden="true">|</span>
          <a href={props.archiveHref} rel="noopener noreferrer" target="_blank">
            archive
          </a>
        </>
      )}

      <span aria-hidden="true">|</span>
      <a
        href={hnItemUrl(props.itemId)}
        rel="noopener noreferrer"
        target="_blank"
      >
        {props.hnLabel}
      </a>
    </>
  );
}

export function StoryMetaLine(props: {
  readonly story: StoryItem;
  readonly authenticated: boolean;
  readonly archiveHref: string | null;
  readonly onToggleBookmark: (story: StoryItem) => void;
  readonly onToggleHide: (story: StoryItem) => void;
  readonly onShare: ((story: StoryItem) => void) | undefined;
}) {
  const { story, archiveHref, onShare } = props;
  const isJob = story.itemType === "job";

  return (
    <div className="hn-story-meta">
      {!isJob && (
        <>
          <span>
            {story.score} {story.score === 1 ? "point" : "points"}
          </span>
          <span>by</span>
          <UserBadge
            username={story.by}
            note={story.authorNote}
            authenticated={props.authenticated}
          />
        </>
      )}

      <Link
        to="/item/$id"
        params={{ id: String(story.id) }}
        title={formatExactUnix(story.time)}
      >
        {formatRelativeUnix(story.time)}
      </Link>

      {story.bestRank !== null && story.bestRank <= 10 && (
        <span
          className="hn-best-rank-tag"
          title={`Peak front-page rank #${String(story.bestRank)}`}
        >
          #{story.bestRank}
        </span>
      )}

      {!isJob && (
        <>
          <span aria-hidden="true">|</span>
          <Link to="/item/$id" params={{ id: String(story.id) }}>
            {formatCommentsLabel(story.descendants)}
            {story.newCommentsCount > 0 && (
              <span className="hn-new-delta">
                (+{story.newCommentsCount} new)
              </span>
            )}
          </Link>
        </>
      )}

      {props.authenticated && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            data-track="story-save"
            className={
              story.bookmarked ? "hn-meta-action is-active" : "hn-meta-action"
            }
            onClick={() => {
              props.onToggleBookmark(story);
            }}
          >
            {story.bookmarked ? "saved" : "save"}
          </button>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            data-track="story-hide"
            className="hn-meta-action"
            onClick={() => {
              props.onToggleHide(story);
            }}
          >
            {story.hidden ? "unhide" : "hide"}
          </button>
        </>
      )}

      <ExternalStoryLinks
        itemId={story.id}
        archiveHref={archiveHref}
        hnLabel="hn"
      />

      {onShare !== undefined && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            data-track="story-share"
            className="hn-meta-action"
            onClick={() => {
              onShare(story);
            }}
          >
            share
          </button>
        </>
      )}
    </div>
  );
}
