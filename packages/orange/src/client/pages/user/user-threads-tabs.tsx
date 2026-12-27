import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type {
  CommentNode,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import {
  CommentItem,
  type CommentActions,
} from "@shepherdjerred/orange/client/components/comment-item.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export type UserProfileTab =
  | "replies"
  | "threads"
  | "comments"
  | "submissions"
  | "upvoted"
  | "hidden";

function useProfileCommentActions(props: {
  readonly username: string;
  readonly viewer: ViewerState | undefined;
}): {
  readonly actionError: string | null;
  readonly buildActions: (storyId: number) => CommentActions;
} {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const callbacks = {
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: trpc.users.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.items.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() });
    },
    onError: (err: { readonly message: string }) => {
      setActionError(err.message);
    },
  };

  const voteMutation = useMutation(
    trpc.hnActions.vote.mutationOptions(callbacks),
  );
  const favoriteMutation = useMutation(
    trpc.hnActions.favorite.mutationOptions(callbacks),
  );
  const replyMutation = useMutation(
    trpc.hnActions.reply.mutationOptions(callbacks),
  );
  const editMutation = useMutation(
    trpc.hnActions.editComment.mutationOptions(callbacks),
  );
  const deleteMutation = useMutation(
    trpc.hnActions.deleteComment.mutationOptions(callbacks),
  );

  const authenticated = props.viewer?.authenticated === true;
  const writesEnabled = props.viewer?.flags.writesEnabled === true;
  const viewerUsername = props.viewer?.account?.hnUsername ?? null;

  const toggleCollapse = (commentId: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  const buildActions = (storyId: number): CommentActions => ({
    authenticated,
    viewerUsername,
    writesEnabled,
    storyId,
    focusedCommentId: null,
    collapsedIds,
    onToggleCollapse: toggleCollapse,
    onVote: (comment: CommentNode) => {
      if (!authenticated) {
        void navigate({ to: "/login" });
        return;
      }
      if (!writesEnabled) {
        window.open(hnItemUrl(comment.id), "_blank", "noopener,noreferrer");
        return;
      }
      voteMutation.mutate({
        itemId: comment.id,
        direction: comment.upvoted ? "un" : "up",
      });
    },
    onFavorite: (comment: CommentNode) => {
      if (!authenticated) return;
      favoriteMutation.mutate({
        itemId: comment.id,
        favorited: !comment.favorited,
        storyId,
      });
    },
    onReply: async (parentId, text) => {
      await replyMutation.mutateAsync({ parentId, storyId, text });
    },
    onEdit: async (itemId, text) => {
      await editMutation.mutateAsync({ itemId, storyId, text });
    },
    onDelete: async (itemId) => {
      await deleteMutation.mutateAsync({ itemId, storyId });
    },
    onJumpTo: (commentId) => {
      document
        .querySelector(`#c-${String(commentId)}`)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
  });

  return { actionError, buildActions };
}

export function UserRepliesTab(props: {
  readonly username: string;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.users.replies.queryOptions({ username: props.username }),
  );
  const { actionError, buildActions } = useProfileCommentActions(props);

  return (
    <>
      {actionError !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {actionError}
        </div>
      )}
      <LoadingBlock values={{ replies: Loaded.fromQuery(query) }}>
        {({ replies }) =>
          replies.length === 0 ? (
            <p className="hn-loading-box">
              No recent replies to {props.username}&apos;s comments or stories.
            </p>
          ) : (
            <ul className="hn-story-list">
              {replies.map((entry) => (
                <li key={entry.reply.id} className="hn-list-row">
                  <div className="hn-story-meta">
                    <span>
                      reply to{" "}
                      {entry.parentKind === "story" ? "story" : "comment"}
                    </span>
                    <span aria-hidden="true">|</span>
                    <Link
                      to="/item/$id"
                      params={{ id: String(entry.storyId) }}
                      hash={`c-${String(entry.reply.id)}`}
                    >
                      on: {entry.storyTitle}
                    </Link>
                  </div>
                  {entry.parentExcerpt.length > 0 && (
                    <p className="hn-hint">
                      &ldquo;{entry.parentExcerpt}&rdquo;
                    </p>
                  )}
                  <CommentItem
                    comment={entry.reply}
                    rootId={entry.reply.id}
                    prevSiblingId={null}
                    nextSiblingId={null}
                    actions={buildActions(entry.storyId)}
                  />
                </li>
              ))}
            </ul>
          )
        }
      </LoadingBlock>
    </>
  );
}

export function UserThreadsTab(props: {
  readonly username: string;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.users.threads.queryOptions({ username: props.username }),
  );
  const { actionError, buildActions } = useProfileCommentActions(props);

  return (
    <>
      {actionError !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {actionError}
        </div>
      )}
      <LoadingBlock values={{ threads: Loaded.fromQuery(query) }}>
        {({ threads }) =>
          threads.length === 0 ? (
            <p className="hn-loading-box">No recent comment threads.</p>
          ) : (
            <ul className="hn-story-list">
              {threads.map((entry) => (
                <li key={entry.comment.id} className="hn-list-row">
                  <div className="hn-story-meta">
                    <Link
                      to="/item/$id"
                      params={{ id: String(entry.parentId) }}
                    >
                      parent
                    </Link>
                    <span aria-hidden="true">|</span>
                    <Link
                      to="/item/$id"
                      params={{ id: String(entry.storyId) }}
                      hash={`c-${String(entry.comment.id)}`}
                    >
                      on: {entry.storyTitle}
                    </Link>
                  </div>
                  <CommentItem
                    comment={entry.comment}
                    rootId={entry.comment.id}
                    prevSiblingId={null}
                    nextSiblingId={null}
                    actions={buildActions(entry.storyId)}
                  />
                </li>
              ))}
            </ul>
          )
        }
      </LoadingBlock>
    </>
  );
}
