import { Link } from "@tanstack/react-router";
import type { StoryItem } from "@shepherdjerred/orange/shared/types.ts";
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

export function StoryMetaLine(props: {
  readonly story: StoryItem;
  readonly authenticated: boolean;
  readonly onToggleBookmark: (story: StoryItem) => void;
  readonly onToggleHide: (story: StoryItem) => void;
}) {
  const { story } = props;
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

      {props.authenticated && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            data-track="story-hide"
            onClick={() => {
              props.onToggleHide(story);
            }}
          >
            {story.hidden ? "unhide" : "hide"}
          </button>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            data-track="story-save"
            onClick={() => {
              props.onToggleBookmark(story);
            }}
          >
            {story.bookmarked ? "saved" : "save"}
          </button>
        </>
      )}

      {!isJob && (
        <>
          <span aria-hidden="true">|</span>
          <Link to="/item/$id" params={{ id: String(story.id) }}>
            {formatCommentsLabel(story.descendants)}
            {story.newCommentsCount > 0 && (
              <span className="hn-new-delta">
                {" "}
                (+{story.newCommentsCount} new)
              </span>
            )}
          </Link>
        </>
      )}
    </div>
  );
}
