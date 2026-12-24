import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  hnItemUrl,
  type CommentNode,
  type StoryDetail,
} from "@shepherdjerred/orange/shared/types.ts";
import type { CommentActions } from "@shepherdjerred/orange/client/components/comment-item.tsx";
import { useKeyboardShortcuts } from "@shepherdjerred/orange/client/lib/keyboard.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

function maxCommentId(comments: readonly CommentNode[]): number {
  let max = 0;
  for (const node of comments) {
    if (node.id > max) max = node.id;
    const childMax = maxCommentId(node.children);
    if (childMax > max) max = childMax;
  }
  return max;
}

function jumpToComment(commentId: number): void {
  const el = document.querySelector(`#c-${String(commentId)}`);
  if (el !== null) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

export function useMarkStoryVisited(
  authenticated: boolean,
  detail: StoryDetail | null | undefined,
): void {
  const trpc = useTRPC();
  const markedVisitForId = useRef<number | null>(null);
  const markVisitedMutation = useMutation(
    trpc.items.markVisited.mutationOptions(),
  );

  // Record visit watermark once per story load (after initial detail renders so
  // new-since-last-visit highlights remain visible for this reading session).
  useEffect(() => {
    if (
      !authenticated ||
      detail === undefined ||
      detail === null ||
      markedVisitForId.current === detail.id
    ) {
      return;
    }
    markedVisitForId.current = detail.id;
    markVisitedMutation.mutate({
      id: detail.id,
      commentCount: detail.descendants,
      maxSeenCommentId: maxCommentId(detail.comments),
    });
  }, [authenticated, detail, markVisitedMutation]);
}

export function useItemMutations(itemId: number) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const callbacks = {
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({
        queryKey: trpc.items.detail.queryKey({ id: itemId }),
      });
      void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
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
  const bookmarkMutation = useMutation(
    trpc.library.toggleBookmark.mutationOptions(callbacks),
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

  return {
    actionError,
    clearActionError: () => {
      setActionError(null);
    },
    voteMutation,
    favoriteMutation,
    bookmarkMutation,
    replyMutation,
    editMutation,
    deleteMutation,
  };
}

export type ItemMutations = ReturnType<typeof useItemMutations>;

export function useThreadNavigation(detail: StoryDetail | null | undefined) {
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [focusedRootIdx, setFocusedRootIdx] = useState(-1);
  const [newCommentCursor, setNewCommentCursor] = useState(-1);

  const rootComments = detail?.comments ?? [];
  const newCommentIds = detail?.newCommentIds ?? [];
  const focusedCommentId = rootComments[focusedRootIdx]?.id ?? null;

  const toggleCollapse = (commentId: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(commentId)) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  };

  const focusRootAt = (nextIdx: number) => {
    setFocusedRootIdx(nextIdx);
    const target = rootComments[nextIdx];
    if (target !== undefined) jumpToComment(target.id);
  };

  const focusPrevRoot = () => {
    if (rootComments.length === 0) return;
    focusRootAt(Math.max(0, focusedRootIdx - 1));
  };

  const focusNextRoot = () => {
    if (rootComments.length === 0) return;
    focusRootAt(Math.min(rootComments.length - 1, focusedRootIdx + 1));
  };

  const jumpNextNew = () => {
    if (newCommentIds.length === 0) return;
    const nextIdx = (newCommentCursor + 1) % newCommentIds.length;
    setNewCommentCursor(nextIdx);
    const targetId = newCommentIds[nextIdx];
    if (targetId !== undefined) jumpToComment(targetId);
  };

  const toggleCollapseAll = () => {
    setCollapsedIds((prev) =>
      prev.size > 0 ? new Set() : new Set(rootComments.map((c) => c.id)),
    );
  };

  const shortcuts = useMemo(
    () => ({
      j: focusNextRoot,
      k: focusPrevRoot,
      n: jumpNextNew,
      x: () => {
        if (focusedCommentId !== null) toggleCollapse(focusedCommentId);
      },
    }),
    [
      rootComments,
      focusedRootIdx,
      focusedCommentId,
      newCommentIds,
      newCommentCursor,
    ],
  );
  useKeyboardShortcuts(shortcuts);

  return {
    collapsedIds,
    focusedCommentId,
    toggleCollapse,
    toggleCollapseAll,
    focusPrevRoot,
    focusNextRoot,
    jumpNextNew,
  };
}

export type ThreadNavigation = ReturnType<typeof useThreadNavigation>;

export function createCommentActions(params: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly viewerUsername: string | null;
  readonly writesEnabled: boolean;
  readonly nav: ThreadNavigation;
  readonly mutations: ItemMutations;
  readonly onRequireLogin: () => void;
}): CommentActions {
  const { detail, authenticated, writesEnabled, nav, mutations } = params;
  return {
    authenticated,
    viewerUsername: params.viewerUsername,
    writesEnabled,
    storyId: detail.id,
    focusedCommentId: nav.focusedCommentId,
    collapsedIds: nav.collapsedIds,
    onToggleCollapse: nav.toggleCollapse,
    onVote: (comment) => {
      if (!authenticated) {
        params.onRequireLogin();
        return;
      }
      if (!writesEnabled) {
        window.open(hnItemUrl(comment.id), "_blank", "noopener,noreferrer");
        return;
      }
      mutations.voteMutation.mutate({
        itemId: comment.id,
        direction: comment.upvoted ? "un" : "up",
      });
    },
    onFavorite: (comment) => {
      if (!authenticated) return;
      mutations.favoriteMutation.mutate({
        itemId: comment.id,
        favorited: !comment.favorited,
      });
    },
    onReply: async (parentId, text) => {
      await mutations.replyMutation.mutateAsync({
        parentId,
        storyId: detail.id,
        text,
      });
    },
    onEdit: async (itemId, text) => {
      await mutations.editMutation.mutateAsync({
        itemId,
        storyId: detail.id,
        text,
      });
    },
    onDelete: async (itemId) => {
      await mutations.deleteMutation.mutateAsync({
        itemId,
        storyId: detail.id,
      });
    },
    onJumpTo: jumpToComment,
  };
}
