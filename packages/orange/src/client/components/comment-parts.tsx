import type {
  CommentNode,
  UserNoteDto,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  formatExactUnix,
  formatRelativeUnix,
} from "@shepherdjerred/orange/client/lib/time.ts";
import { RichText } from "./rich-text.tsx";
import { UserBadge } from "./user-badge.tsx";

let lastScrolledHash = "";

/** The browser looks for the linked comment before comments have loaded. */
export function scrollToLinkedComment(
  element: HTMLElement | null,
): (() => void) | undefined {
  if (element === null || typeof location === "undefined") return undefined;
  const targetHash = `#${element.id}`;
  if (lastScrolledHash !== targetHash && location.hash === targetHash) {
    lastScrolledHash = targetHash;
    element.scrollIntoView({ block: "start" });
  }
  return () => {
    if (lastScrolledHash === targetHash) {
      lastScrolledHash = "";
    }
  };
}

export function MutedCommentCard(props: {
  readonly comment: CommentNode;
  readonly authorNote: UserNoteDto;
  readonly onReveal: () => void;
}) {
  const { comment, authorNote } = props;
  const noteSuffix = authorNote.note.length > 0 ? ` — ${authorNote.note}` : "";
  const repliesSuffix =
    comment.descendantCount > 0
      ? `(+${String(comment.descendantCount)} replies)`
      : "";

  return (
    <article
      ref={scrollToLinkedComment}
      className="hn-comment"
      id={`c-${String(comment.id)}`}
      data-comment-id={comment.id}
      data-depth={comment.depth}
      data-deep={comment.depth >= 4 ? "true" : undefined}
    >
      <div className="hn-comment-head hn-comment-muted">
        <span>
          muted: <strong>{comment.by ?? "[deleted]"}</strong>
          {noteSuffix}
        </span>
        <button type="button" onClick={props.onReveal}>
          {repliesSuffix.length > 0 ? `[show ${repliesSuffix}]` : "[show]"}
        </button>
      </div>
    </article>
  );
}

export function CommentVoteControl(props: {
  readonly comment: CommentNode;
  readonly canDownvote?: boolean | undefined;
  readonly downvoted?: boolean | undefined;
  readonly onVote: (comment: CommentNode) => void;
  readonly onDownvote?: ((comment: CommentNode) => void) | undefined;
}) {
  const { comment } = props;
  if (comment.deleted || comment.dead) {
    return <span />;
  }

  return (
    <div className="hn-vote-stack">
      <button
        type="button"
        className={comment.upvoted ? "hn-vote-btn is-upvoted" : "hn-vote-btn"}
        aria-label={
          comment.upvoted
            ? `Remove upvote on comment by ${comment.by ?? "user"}`
            : `Upvote comment by ${comment.by ?? "user"}`
        }
        aria-pressed={comment.upvoted}
        onClick={() => {
          props.onVote(comment);
        }}
      >
        <span className="hn-vote-triangle" aria-hidden="true" />
      </button>
      {props.canDownvote === true && props.onDownvote !== undefined && (
        <button
          type="button"
          className={
            props.downvoted === true ? "hn-vote-btn is-upvoted" : "hn-vote-btn"
          }
          aria-label={
            props.downvoted === true
              ? `Remove downvote on comment by ${comment.by ?? "user"}`
              : `Downvote comment by ${comment.by ?? "user"}`
          }
          aria-pressed={props.downvoted === true}
          onClick={() => {
            props.onDownvote?.(comment);
          }}
        >
          <span className="hn-vote-triangle-down" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function CommentHead(props: {
  readonly comment: CommentNode;
  readonly rootId: number;
  readonly prevSiblingId: number | null;
  readonly nextSiblingId: number | null;
  readonly isCollapsed: boolean;
  readonly authenticated: boolean;
  readonly onJumpTo: (commentId: number) => void;
  readonly onToggleCollapse: (commentId: number) => void;
}) {
  const { comment, prevSiblingId, nextSiblingId, isCollapsed } = props;
  const hiddenLabel = `[+${String(comment.descendantCount + 1)} more]`;

  return (
    <div className="hn-comment-head">
      {comment.by === null ? (
        <span>[deleted]</span>
      ) : (
        <UserBadge
          username={comment.by}
          note={comment.authorNote}
          isOp={comment.isOp}
          authenticated={props.authenticated}
        />
      )}

      <a
        href={`#c-${String(comment.id)}`}
        title={formatExactUnix(comment.time)}
      >
        {formatRelativeUnix(comment.time)}
      </a>

      {comment.isNewSinceLastVisit && (
        <span className="hn-new-pill">[new]</span>
      )}

      {comment.depth > 0 && (
        <>
          {comment.depth > 1 && (
            <>
              <span aria-hidden="true">|</span>
              <button
                type="button"
                onClick={() => {
                  props.onJumpTo(props.rootId);
                }}
              >
                root
              </button>
            </>
          )}
          <span aria-hidden="true">|</span>
          <button
            type="button"
            onClick={() => {
              props.onJumpTo(comment.parentId);
            }}
          >
            parent
          </button>
        </>
      )}

      {prevSiblingId !== null && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            onClick={() => {
              props.onJumpTo(prevSiblingId);
            }}
          >
            prev
          </button>
        </>
      )}

      {nextSiblingId !== null && (
        <>
          <span aria-hidden="true">|</span>
          <button
            type="button"
            onClick={() => {
              props.onJumpTo(nextSiblingId);
            }}
          >
            next
          </button>
        </>
      )}

      <button
        type="button"
        aria-expanded={!isCollapsed}
        aria-label={
          isCollapsed
            ? `Expand comment thread (${String(comment.descendantCount + 1)} comments)`
            : "Collapse comment thread"
        }
        onClick={() => {
          props.onToggleCollapse(comment.id);
        }}
      >
        {isCollapsed ? hiddenLabel : "[–]"}
      </button>
    </div>
  );
}

export function CommentBody(props: { readonly comment: CommentNode }) {
  const { comment } = props;
  if (comment.deleted) {
    return <div className="hn-richtext hn-hint">[deleted]</div>;
  }
  if (comment.dead) {
    return <div className="hn-richtext hn-hint">[flagged]</div>;
  }
  return <RichText blocks={comment.blocks} />;
}
