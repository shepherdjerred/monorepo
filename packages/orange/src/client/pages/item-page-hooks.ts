import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type {
  CommentNode,
  StoryDetail,
} from "@shepherdjerred/orange/shared/types.ts";
import type { CommentActions } from "@shepherdjerred/orange/client/components/comment-item.tsx";
import { useKeyboardShortcuts } from "@shepherdjerred/orange/client/lib/keyboard.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

function findAncestorIds(
  comments: readonly CommentNode[],
  targetId: number,
  trail: readonly number[] = [],
): readonly number[] | null {
  for (const comment of comments) {
    if (comment.id === targetId) return trail;
    const nested = findAncestorIds(comment.children, targetId, [
      ...trail,
      comment.id,
    ]);
    if (nested !== null) return nested;
  }
  return null;
}

function jumpToComment(commentId: number): void {
  const el = document.querySelector(`#c-${String(commentId)}`);
  if (el !== null) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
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
  const hideMutation = useMutation(
    trpc.hnActions.hide.mutationOptions(callbacks),
  );
  const flagMutation = useMutation(
    trpc.hnActions.flag.mutationOptions(callbacks),
  );
  const vouchMutation = useMutation(
    trpc.hnActions.vouch.mutationOptions(callbacks),
  );
  const editStoryMutation = useMutation(
    trpc.hnActions.editStory.mutationOptions(callbacks),
  );
  const deleteStoryMutation = useMutation(
    trpc.hnActions.deleteStory.mutationOptions(callbacks),
  );
  const [downvotedIds, setDownvotedIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [flaggedIds, setFlaggedIds] = useState<Set<number>>(() => new Set());

  const toggleDownvoted = (id: number, active: boolean) => {
    setDownvotedIds((prev) => {
      const next = new Set(prev);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleFlagged = (id: number, active: boolean) => {
    setFlaggedIds((prev) => {
      const next = new Set(prev);
      if (active) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return {
    actionError,
    clearActionError: () => {
      setActionError(null);
    },
    downvotedIds,
    flaggedIds,
    toggleDownvoted,
    toggleFlagged,
    voteMutation,
    favoriteMutation,
    bookmarkMutation,
    replyMutation,
    editMutation,
    deleteMutation,
    hideMutation,
    flagMutation,
    vouchMutation,
    editStoryMutation,
    deleteStoryMutation,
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

  const revealAndJump = (targetId: number) => {
    const ancestors = findAncestorIds(rootComments, targetId);
    if (ancestors?.some((id) => collapsedIds.has(id)) === true) {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        for (const id of ancestors) next.delete(id);
        return next;
      });
      requestAnimationFrame(() => {
        jumpToComment(targetId);
      });
      return;
    }
    jumpToComment(targetId);
  };

  const jumpNextNew = () => {
    if (newCommentIds.length === 0) return;
    const nextIdx = (newCommentCursor + 1) % newCommentIds.length;
    setNewCommentCursor(nextIdx);
    const targetId = newCommentIds[nextIdx];
    if (targetId !== undefined) revealAndJump(targetId);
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
      collapsedIds,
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
    jumpNextNew,
    revealAndJump,
  };
}

export type ThreadNavigation = ReturnType<typeof useThreadNavigation>;

export function createCommentActions(params: {
  readonly detail: StoryDetail;
  readonly authenticated: boolean;
  readonly viewerUsername: string | null;
  readonly viewerKarma: number | null;
  readonly writesEnabled: boolean;
  readonly nav: ThreadNavigation;
  readonly mutations: ItemMutations;
  readonly onRequireLogin: () => void;
}): CommentActions {
  const { detail, authenticated, writesEnabled, nav, mutations } = params;
  return {
    authenticated,
    viewerUsername: params.viewerUsername,
    viewerKarma: params.viewerKarma,
    writesEnabled,
    storyId: detail.id,
    focusedCommentId: nav.focusedCommentId,
    collapsedIds: nav.collapsedIds,
    downvotedIds: mutations.downvotedIds,
    flaggedIds: mutations.flaggedIds,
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
      const wasDownvoted = mutations.downvotedIds.has(comment.id);
      if (wasDownvoted) mutations.toggleDownvoted(comment.id, false);
      mutations.voteMutation.mutate(
        {
          itemId: comment.id,
          direction: comment.upvoted ? "un" : "up",
        },
        {
          onError: () => {
            if (wasDownvoted) mutations.toggleDownvoted(comment.id, true);
          },
        },
      );
    },
    onDownvote: (comment) => {
      if (!authenticated || !writesEnabled) return;
      const next = !mutations.downvotedIds.has(comment.id);
      mutations.toggleDownvoted(comment.id, next);
      mutations.voteMutation.mutate(
        {
          itemId: comment.id,
          direction: next ? "down" : "un",
        },
        {
          onError: () => {
            mutations.toggleDownvoted(comment.id, !next);
          },
        },
      );
    },
    onFlag: (comment) => {
      if (!authenticated || !writesEnabled) return;
      const next = !mutations.flaggedIds.has(comment.id);
      mutations.toggleFlagged(comment.id, next);
      mutations.flagMutation.mutate(
        {
          itemId: comment.id,
          storyId: detail.id,
          flagged: next,
        },
        {
          onError: () => {
            mutations.toggleFlagged(comment.id, !next);
          },
        },
      );
    },
    onVouch: (comment) => {
      if (!authenticated || !writesEnabled) return;
      mutations.vouchMutation.mutate({
        itemId: comment.id,
        storyId: detail.id,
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
    onJumpTo: nav.revealAndJump,
  };
}
