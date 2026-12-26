import { Link } from "@tanstack/react-router";
import type { StoryDetail } from "@shepherdjerred/orange/shared/types.ts";

export function StoryModerationActions(props: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly viewerKarma: number;
  readonly flagged: boolean;
  readonly onToggleHide: () => void;
  readonly onToggleFlag: () => void;
  readonly onVouch: () => void;
}) {
  const { detail } = props;
  if (!props.authenticated) return null;
  const isStoryLike = detail.itemType !== "comment";
  return (
    <>
      {isStoryLike && (
        <>
          <span aria-hidden="true">|</span>
          <button type="button" onClick={props.onToggleHide}>
            {detail.hidden ? "unhide" : "hide"}
          </button>
        </>
      )}
      {props.writesEnabled && props.viewerKarma >= 31 && (
        <>
          <span aria-hidden="true">|</span>
          <button type="button" onClick={props.onToggleFlag}>
            {props.flagged ? "unflag" : "flag"}
          </button>
        </>
      )}
      {props.writesEnabled &&
        props.viewerKarma >= 31 &&
        detail.dead === true && (
          <>
            <span aria-hidden="true">|</span>
            <button type="button" onClick={props.onVouch}>
              vouch
            </button>
          </>
        )}
    </>
  );
}

export function PollOptionsList(props: {
  readonly options: NonNullable<StoryDetail["pollOptions"]>;
  readonly onVoteOption: (optionId: number) => void;
}) {
  if (props.options.length === 0) return null;
  return (
    <ul className="hn-poll-options">
      {props.options.map((opt) => (
        <li key={opt.id} className="hn-poll-option">
          <button
            type="button"
            className="hn-vote-btn"
            aria-label={`Upvote poll option: ${opt.text}`}
            onClick={() => {
              props.onVoteOption(opt.id);
            }}
          >
            <span className="hn-vote-triangle" aria-hidden="true" />
          </button>
          <div>
            <div>{opt.text}</div>
            <div className="hn-story-meta">
              {opt.points} {opt.points === 1 ? "point" : "points"}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ThreadToolbar(props: {
  readonly itemId: number;
  readonly sort: "default" | "latest";
  readonly commentCount: number;
  readonly newCommentCount: number;
  readonly onJumpNextNew: () => void;
}) {
  if (props.newCommentCount === 0 && props.commentCount === 0) return null;
  return (
    <div className="hn-thread-toolbar hn-inline">
      {props.newCommentCount > 0 && (
        <button type="button" className="hn-btn" onClick={props.onJumpNextNew}>
          {props.newCommentCount} new comments: next (n)
        </button>
      )}
      {props.commentCount > 1 && (
        <span className="hn-hint">
          sort:{" "}
          {props.sort === "latest" ? (
            <>
              <Link
                to="/item/$id"
                params={{ id: String(props.itemId) }}
                search={{}}
              >
                default
              </Link>{" "}
              | <strong>latest</strong>
            </>
          ) : (
            <>
              <strong>default</strong> |{" "}
              <Link
                to="/item/$id"
                params={{ id: String(props.itemId) }}
                search={{ sort: "latest" }}
              >
                latest
              </Link>
            </>
          )}
        </span>
      )}
    </div>
  );
}
