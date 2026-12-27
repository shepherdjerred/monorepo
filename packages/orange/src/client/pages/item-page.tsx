import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { DEFAULT_ACCOUNT_PREFERENCES } from "@shepherdjerred/orange/shared/choices.ts";
import { hnItemUrl } from "@shepherdjerred/orange/shared/links.ts";
import type {
  StoryDetail,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { CommentTree } from "@shepherdjerred/orange/client/components/comment-tree.tsx";
import { findListedStory } from "@shepherdjerred/orange/client/lib/listed-story.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { ItemHeader, ThreadToolbar } from "./item-header.tsx";
import {
  createCommentActions,
  useItemMutations,
  useThreadNavigation,
  type ItemMutations,
  type ThreadNavigation,
} from "./item-page-hooks.ts";

function ItemDetailView(props: {
  readonly detail: StoryDetail;
  /** Only the story is known so far, from the list the reader came from. */
  readonly commentsPending: boolean;
  readonly hasStaleError: boolean;
  readonly viewer: ViewerState | undefined;
  readonly mutations: ItemMutations;
  readonly nav: ThreadNavigation;
  readonly onRequireLogin: () => void;
}) {
  const { detail, mutations, nav } = props;
  const prefs =
    props.viewer?.account?.preferences ?? DEFAULT_ACCOUNT_PREFERENCES;
  const authenticated = props.viewer?.authenticated === true;
  const writesEnabled = props.viewer?.flags.writesEnabled === true;
  const viewerUsername = props.viewer?.account?.hnUsername ?? null;

  const commentActions = createCommentActions({
    detail,
    authenticated,
    viewerUsername,
    writesEnabled,
    nav,
    mutations,
    onRequireLogin: props.onRequireLogin,
  });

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
        linkPrefs={prefs}
        openExternalInNewTab={prefs.openExternalInNewTab}
        replyPending={mutations.replyMutation.isPending}
        onVoteStory={() => {
          if (!authenticated) {
            props.onRequireLogin();
            return;
          }
          if (!writesEnabled) {
            window.open(hnItemUrl(detail.id), "_blank", "noopener,noreferrer");
            return;
          }
          mutations.voteMutation.mutate({
            itemId: detail.id,
            direction: detail.upvoted ? "un" : "up",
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
        newCommentCount={detail.newCommentIds.length}
        onJumpNextNew={nav.jumpNextNew}
      />

      {props.commentsPending ? (
        <div className="hn-loading-box" role="status">
          Loading comments…
        </div>
      ) : (
        <CommentTree comments={detail.comments} actions={commentActions} />
      )}
    </>
  );
}

export default function ItemPage(props: {
  readonly itemId: number;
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
