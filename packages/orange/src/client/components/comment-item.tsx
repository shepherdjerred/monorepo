import { useState } from "react";
import { hnItemUrl, hnReplyUrl } from "@shepherdjerred/orange/shared/links.ts";
import { richTextToPlain } from "@shepherdjerred/orange/shared/rich-text-plain.ts";
import type { CommentNode } from "@shepherdjerred/orange/shared/types.ts";
import { InlineComposer } from "./comment-composer.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import {
  CommentBody,
  CommentHead,
  CommentVoteControl,
  MutedCommentCard,
  scrollToLinkedComment,
} from "./comment-parts.tsx";

export type CommentActions = {
  readonly authenticated: boolean;
  readonly viewerUsername: string | null;
  readonly viewerKarma?: number | null | undefined;
  readonly writesEnabled: boolean;
  readonly storyId: number;
  readonly focusedCommentId: number | null;
  readonly collapsedIds: ReadonlySet<number>;
  readonly downvotedIds?: ReadonlySet<number> | undefined;
  readonly flaggedIds?: ReadonlySet<number> | undefined;
  readonly onToggleCollapse: (commentId: number) => void;
  readonly onVote: (comment: CommentNode) => void;
  readonly onDownvote?: ((comment: CommentNode) => void) | undefined;
  readonly onFlag?: ((comment: CommentNode) => void) | undefined;
  readonly onVouch?: ((comment: CommentNode) => void) | undefined;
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

function CommentFlagButton(props: {
  readonly comment: CommentNode;
  readonly actions: CommentActions;
  readonly isOwnComment: boolean;
  readonly canWrite: boolean;
}) {
  const { comment, actions } = props;
  const karma = actions.viewerKarma ?? 0;
  if (
    !props.canWrite ||
    props.isOwnComment ||
    karma < 31 ||
    actions.onFlag === undefined
  ) {
    return null;
  }
  return (
    <button
      type="button"
      onClick={() => {
        actions.onFlag?.(comment);
      }}
    >
      {actions.flaggedIds?.has(comment.id) === true ? "unflag" : "flag"}
    </button>
  );
}

function CommentFooter(props: {
  readonly comment: CommentNode;
  readonly actions: CommentActions;
  readonly isOwnComment: boolean;
  readonly deleting: boolean;
  readonly onToggleReply: () => void;
  readonly onToggleEdit: () => void;
  readonly onRequestDelete: () => void;
}) {
  const { comment, actions } = props;
  const canWrite = actions.authenticated && actions.writesEnabled;
  const karma = actions.viewerKarma ?? 0;

  if (comment.deleted) {
    return null;
  }

  if (comment.dead) {
    if (!canWrite || karma < 31 || actions.onVouch === undefined) return null;
    return (
      <div className="hn-comment-footer">
        <button
          type="button"
          onClick={() => {
            actions.onVouch?.(comment);
          }}
        >
          vouch
        </button>
      </div>
    );
  }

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

      <CommentFlagButton
        comment={comment}
        actions={actions}
        isOwnComment={props.isOwnComment}
        canWrite={canWrite}
      />

      {props.isOwnComment && actions.writesEnabled && (
        <>
          <button type="button" onClick={props.onToggleEdit}>
            edit
          </button>
          <button
            type="button"
            disabled={props.deleting}
            onClick={props.onRequestDelete}
          >
            {props.deleting ? "deleting…" : "delete"}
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
          pendingLabel="Saving…"
          initialText={richTextToPlain(comment.blocks)}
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
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const handleConfirmDelete = async () => {
    setDeleteConfirmOpen(false);
    setDeleting(true);
    try {
      await actions.onDelete(comment.id);
    } finally {
      setDeleting(false);
    }
  };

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
      ref={scrollToLinkedComment}
      className="hn-comment"
      id={`c-${String(comment.id)}`}
      data-comment-id={comment.id}
      data-depth={comment.depth}
      data-deep={comment.depth >= 4 ? "true" : undefined}
    >
      <div className={innerClasses}>
        <CommentVoteControl
          comment={comment}
          canDownvote={
            actions.authenticated &&
            actions.writesEnabled &&
            !isOwnComment &&
            (actions.viewerKarma ?? 0) >= 501
          }
          downvoted={actions.downvotedIds?.has(comment.id) === true}
          onVote={actions.onVote}
          onDownvote={actions.onDownvote}
        />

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
                deleting={deleting}
                onToggleReply={() => {
                  setReplyOpen((prev) => !prev);
                  setEditOpen(false);
                }}
                onToggleEdit={() => {
                  setEditOpen((prev) => !prev);
                  setReplyOpen(false);
                }}
                onRequestDelete={() => {
                  setDeleteConfirmOpen(true);
                }}
              />
              <ConfirmDialog
                open={deleteConfirmOpen}
                title="Delete comment?"
                body="This deletes your comment on Hacker News. HN only allows deletion within 2 hours if it has no replies."
                confirmLabel="Delete"
                pending={deleting}
                onCancel={() => {
                  setDeleteConfirmOpen(false);
                }}
                onConfirm={() => {
                  void handleConfirmDelete();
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
