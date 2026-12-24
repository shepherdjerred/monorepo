import { useState } from "react";
import {
  hnItemUrl,
  hnReplyUrl,
  type CommentNode,
} from "@shepherdjerred/orange/shared/types.ts";
import { InlineComposer } from "./comment-composer.tsx";
import {
  CommentBody,
  CommentHead,
  CommentVoteControl,
  MutedCommentCard,
} from "./comment-parts.tsx";

export type CommentActions = {
  readonly authenticated: boolean;
  readonly viewerUsername: string | null;
  readonly writesEnabled: boolean;
  readonly storyId: number;
  readonly focusedCommentId: number | null;
  readonly collapsedIds: ReadonlySet<number>;
  readonly onToggleCollapse: (commentId: number) => void;
  readonly onVote: (comment: CommentNode) => void;
  readonly onFavorite: (comment: CommentNode) => void;
  readonly onReply: (parentId: number, text: string) => Promise<void>;
  readonly onEdit: (itemId: number, text: string) => Promise<void>;
  readonly onDelete: (itemId: number) => Promise<void>;
  readonly onJumpTo: (commentId: number) => void;
};

function isViewerComment(
  viewerUsername: string | null,
  author: string | null,
): boolean {
  return (
    viewerUsername !== null &&
    author !== null &&
    viewerUsername.toLowerCase() === author.toLowerCase()
  );
}

function CommentFooter(props: {
  readonly comment: CommentNode;
  readonly actions: CommentActions;
  readonly isOwnComment: boolean;
  readonly onToggleReply: () => void;
  readonly onToggleEdit: () => void;
}) {
  const { comment, actions } = props;
  if (comment.deleted || comment.dead) {
    return null;
  }

  const canWrite = actions.authenticated && actions.writesEnabled;

  return (
    <div className="hn-comment-footer">
      {canWrite ? (
        <button type="button" onClick={props.onToggleReply}>
          reply
        </button>
      ) : (
        <a
          href={hnReplyUrl(comment.id)}
          rel="noopener noreferrer"
          target="_blank"
        >
          reply on hn
        </a>
      )}

      {canWrite && (
        <button
          type="button"
          onClick={() => {
            actions.onFavorite(comment);
          }}
        >
          {comment.favorited ? "unfavorite" : "favorite"}
        </button>
      )}

      {props.isOwnComment && actions.writesEnabled && (
        <>
          <button type="button" onClick={props.onToggleEdit}>
            edit
          </button>
          <button
            type="button"
            onClick={() => {
              void actions.onDelete(comment.id);
            }}
          >
            delete
          </button>
        </>
      )}

      <a href={hnItemUrl(comment.id)} rel="noopener noreferrer" target="_blank">
        hn
      </a>
    </div>
  );
}

function CommentComposers(props: {
  readonly comment: CommentNode;
  readonly actions: CommentActions;
  readonly replyOpen: boolean;
  readonly editOpen: boolean;
  readonly onCloseReply: () => void;
  readonly onCloseEdit: () => void;
}) {
  const { comment, actions } = props;
  return (
    <>
      {props.replyOpen && (
        <InlineComposer
          label={`Reply to ${comment.by ?? "comment"}`}
          submitLabel="Reply"
          onSubmit={(text) => actions.onReply(comment.id, text)}
          onCancel={props.onCloseReply}
        />
      )}

      {props.editOpen && (
        <InlineComposer
          label="Edit comment"
          submitLabel="Save edit"
          onSubmit={(text) => actions.onEdit(comment.id, text)}
          onCancel={props.onCloseEdit}
        />
      )}
    </>
  );
}

function CommentChildren(props: {
  readonly comment: CommentNode;
  readonly rootId: number;
  readonly actions: CommentActions;
}) {
  const { comment, actions } = props;
  if (comment.children.length === 0) {
    return null;
  }

  return (
    <div className="hn-comment-children">
      <button
        type="button"
        className="hn-collapse-rail"
        aria-label={`Collapse replies to ${comment.by ?? "comment"}`}
        title="Collapse branch"
        onClick={() => {
          actions.onToggleCollapse(comment.id);
        }}
      />
      {comment.children.map((child, idx) => (
        <CommentItem
          key={child.id}
          comment={child}
          rootId={props.rootId}
          prevSiblingId={comment.children[idx - 1]?.id ?? null}
          nextSiblingId={comment.children[idx + 1]?.id ?? null}
          actions={actions}
        />
      ))}
    </div>
  );
}

export function CommentItem(props: {
  readonly comment: CommentNode;
  readonly rootId: number;
  readonly prevSiblingId: number | null;
  readonly nextSiblingId: number | null;
  readonly actions: CommentActions;
}) {
  const { comment, actions } = props;
  const isCollapsed = actions.collapsedIds.has(comment.id);
  const [revealedMuted, setRevealedMuted] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  if (!revealedMuted && comment.authorNote?.muted === true) {
    return (
      <MutedCommentCard
        comment={comment}
        authorNote={comment.authorNote}
        onReveal={() => {
          setRevealedMuted(true);
        }}
      />
    );
  }

  const isOwnComment = isViewerComment(actions.viewerUsername, comment.by);
  const innerClasses = [
    "hn-comment-inner",
    comment.isNewSinceLastVisit ? "is-new" : "",
    actions.focusedCommentId === comment.id ? "is-focused" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article
      className="hn-comment"
      id={`c-${String(comment.id)}`}
      data-comment-id={comment.id}
      data-depth={comment.depth}
      data-deep={comment.depth >= 4 ? "true" : undefined}
    >
      <div className={innerClasses}>
        <CommentVoteControl comment={comment} onVote={actions.onVote} />

        <div className="hn-comment-content">
          <CommentHead
            comment={comment}
            rootId={props.rootId}
            prevSiblingId={props.prevSiblingId}
            nextSiblingId={props.nextSiblingId}
            isCollapsed={isCollapsed}
            authenticated={actions.authenticated}
            onJumpTo={actions.onJumpTo}
            onToggleCollapse={actions.onToggleCollapse}
          />

          {!isCollapsed && (
            <>
              <CommentBody comment={comment} />
              <CommentFooter
                comment={comment}
                actions={actions}
                isOwnComment={isOwnComment}
                onToggleReply={() => {
                  setReplyOpen((prev) => !prev);
                  setEditOpen(false);
                }}
                onToggleEdit={() => {
                  setEditOpen((prev) => !prev);
                  setReplyOpen(false);
                }}
              />
              <CommentComposers
                comment={comment}
                actions={actions}
                replyOpen={replyOpen}
                editOpen={editOpen}
                onCloseReply={() => {
                  setReplyOpen(false);
                }}
                onCloseEdit={() => {
                  setEditOpen(false);
                }}
              />
            </>
          )}
        </div>
      </div>

      {!isCollapsed && (
        <CommentChildren
          comment={comment}
          rootId={props.rootId}
          actions={actions}
        />
      )}
    </article>
  );
}
