import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type {
  CommentNode,
  StoryDetail,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { CommentTree } from "@shepherdjerred/orange/client/components/comment-tree.tsx";
import { findListedStory } from "@shepherdjerred/orange/client/lib/listed-story.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { ItemHeader } from "./item-header.tsx";
import { ThreadToolbar } from "./item/item-extras.tsx";
import {
  createCommentActions,
  useItemMutations,
  useThreadNavigation,
  type ItemMutations,
  type ThreadNavigation,
} from "./item-page-hooks.ts";

function flattenCommentsByLatest(
  comments: readonly CommentNode[],
): readonly CommentNode[] {
  const flat: CommentNode[] = [];
  const walk = (nodes: readonly CommentNode[]) => {
    for (const node of nodes) {
      flat.push({ ...node, depth: 0, children: [] });
      walk(node.children);
    }
  };
  walk(comments);
  flat.sort((a, b) => b.time - a.time);
  return flat;
}

function voteOrRedirect(params: {
  readonly authenticated: boolean;
  readonly writesEnabled: boolean;
  readonly itemId: number;
  readonly direction: "up" | "un";
  readonly mutations: ItemMutations;
  readonly onRequireLogin: () => void;
}): void {
  if (!params.authenticated) {
    params.onRequireLogin();
    return;
  }
  if (!params.writesEnabled) {
    window.open(hnItemUrl(params.itemId), "_blank", "noopener,noreferrer");
    return;
  }
  params.mutations.voteMutation.mutate({
    itemId: params.itemId,
    direction: params.direction,
  });
}

function extractViewerMeta(viewer: ViewerState | undefined) {
  return {
    prefs: viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES,
    authenticated: viewer?.authenticated === true,
    writesEnabled: viewer?.flags.writesEnabled === true,
    viewerUsername: viewer?.account?.hnUsername ?? null,
    viewerKarma: viewer?.account?.hnKarma ?? null,
  };
}

function ItemDetailView(props: {
  readonly detail: StoryDetail;
  /** Only the story is known so far, from the list the reader came from. */
  readonly commentsPending: boolean;
  readonly hasStaleError: boolean;
  readonly sort: "default" | "latest";
  readonly viewer: ViewerState | undefined;
  readonly mutations: ItemMutations;
  readonly nav: ThreadNavigation;
  readonly onRequireLogin: () => void;
}) {
  const { detail, mutations, nav } = props;
  const { prefs, authenticated, writesEnabled, viewerUsername, viewerKarma } =
    extractViewerMeta(props.viewer);

  const commentActions = createCommentActions({
    detail,
    authenticated,
    viewerUsername,
    viewerKarma,
    writesEnabled,
    nav,
    mutations,
    onRequireLogin: props.onRequireLogin,
  });

  const displayedComments =
    props.sort === "latest"
      ? flattenCommentsByLatest(detail.comments)
      : detail.comments;

  return (
    <>
      {props.hasStaleError && (
        <div className="hn-banner hn-banner-warn" role="status">
          Couldn&apos;t refresh. Showing the last comments loaded.
        </div>
      )}

      <ItemHeader
        detail={detail}
        authenticated={authenticated}
        writesEnabled={writesEnabled}
        viewerKarma={viewerKarma ?? 0}
        flagged={mutations.flaggedIds.has(detail.id)}
        linkPrefs={prefs}
        openExternalInNewTab={prefs.openExternalInNewTab}
        replyPending={mutations.replyMutation.isPending}
        onVoteStory={() => {
          voteOrRedirect({
            authenticated,
            writesEnabled,
            itemId: detail.id,
            direction: detail.upvoted ? "un" : "up",
            mutations,
            onRequireLogin: props.onRequireLogin,
          });
        }}
        onVotePollOption={(optionId) => {
          voteOrRedirect({
            authenticated,
            writesEnabled,
            itemId: optionId,
            direction: "up",
            mutations,
            onRequireLogin: props.onRequireLogin,
          });
        }}
        onToggleBookmark={() => {
          mutations.bookmarkMutation.mutate({
            itemId: detail.id,
            saved: !detail.bookmarked,
            titleSnapshot: detail.title,
            urlSnapshot: detail.url,
            authorSnapshot: detail.by,
          });
        }}
        onToggleFavorite={() => {
          mutations.favoriteMutation.mutate({
            itemId: detail.id,
            favorited: !detail.favorited,
            titleSnapshot: detail.title,
            urlSnapshot: detail.url,
            authorSnapshot: detail.by,
          });
        }}
        onToggleHide={() => {
          mutations.hideMutation.mutate({
            itemId: detail.id,
            hidden: !detail.hidden,
          });
        }}
        onToggleFlag={() => {
          const next = !mutations.flaggedIds.has(detail.id);
          mutations.toggleFlagged(detail.id, next);
          mutations.flagMutation.mutate({
            itemId: detail.id,
            storyId: detail.id,
            flagged: next,
          });
        }}
        onVouch={() => {
          mutations.vouchMutation.mutate({
            itemId: detail.id,
            storyId: detail.id,
          });
        }}
        onSubmitReply={(text, onPosted) => {
          mutations.replyMutation.mutate(
            {
              parentId: detail.id,
              storyId: detail.id,
              text,
            },
            { onSuccess: onPosted },
          );
        }}
      />

      <ThreadToolbar
        itemId={detail.id}
        sort={props.sort}
        commentCount={Math.max(detail.descendants, detail.comments.length)}
        newCommentCount={detail.newCommentIds.length}
        onJumpNextNew={nav.jumpNextNew}
      />

      {props.commentsPending ? (
        <div className="hn-loading-box" role="status">
          Loading comments…
        </div>
      ) : (
        <CommentTree comments={displayedComments} actions={commentActions} />
      )}
    </>
  );
}

export default function ItemPage(props: {
  readonly itemId: number;
  readonly sort?: "latest" | undefined;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const detailQuery = useQuery(
    trpc.items.detail.queryOptions(
      { id: props.itemId },
      {
        placeholderData: () => findListedStory(queryClient, trpc, props.itemId),
      },
    ),
  );
  const loaded = Loaded.fromQuery(detailQuery);

  const mutations = useItemMutations(props.itemId);
  const nav = useThreadNavigation(detailQuery.data);

  const onRequireLogin = () => {
    void navigate({ to: "/login" });
  };

  return (
    <div>
      <PageTitle name={detailQuery.data?.title} />
      {mutations.actionError !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          <span>{mutations.actionError}</span>
          <button
            type="button"
            className="hn-btn"
            onClick={mutations.clearActionError}
          >
            Dismiss
          </button>
        </div>
      )}

      <LoadingBlock values={{ detail: loaded }}>
        {({ detail }, meta) => {
          if (detail === null) {
            return (
              <div className="hn-loading-box">
                Item #{props.itemId} was not found.{" "}
                <Link to="/">Back to front page</Link>
              </div>
            );
          }

          return (
            <ItemDetailView
              detail={detail}
              commentsPending={detailQuery.isPlaceholderData}
              hasStaleError={meta.errors.length > 0}
              sort={props.sort === "latest" ? "latest" : "default"}
              viewer={props.viewer}
              mutations={mutations}
              nav={nav}
              onRequireLogin={onRequireLogin}
            />
          );
        }}
      </LoadingBlock>
    </div>
  );
}
