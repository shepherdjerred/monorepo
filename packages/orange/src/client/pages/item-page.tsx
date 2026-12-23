import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DEFAULT_ACCOUNT_PREFERENCES,
  type StoryDetail,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { CommentTree } from "@shepherdjerred/orange/client/components/comment-tree.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { ItemHeader, ThreadToolbar } from "./item-header.tsx";
import {
  createCommentActions,
  useItemMutations,
  useMarkStoryVisited,
  useThreadNavigation,
  type ItemMutations,
  type ThreadNavigation,
} from "./item-page-hooks.ts";

function ItemDetailView(props: {
  readonly detail: StoryDetail;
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
          Showing cached thread — latest refresh failed.
        </div>
      )}

      <ItemHeader
        detail={detail}
        authenticated={authenticated}
        writesEnabled={writesEnabled}
        viewerUsername={viewerUsername}
        archiveProvider={prefs.archiveProvider}
        openExternalInNewTab={prefs.openExternalInNewTab}
        replyPending={mutations.replyMutation.isPending}
        onVoteStory={() => {
          if (!authenticated) {
            props.onRequireLogin();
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
        topLevelCount={detail.comments.length}
        totalCount={detail.descendants}
        newCommentCount={detail.newCommentIds.length}
        hasCollapsed={nav.collapsedIds.size > 0}
        onJumpNextNew={nav.jumpNextNew}
        onPrevRoot={nav.focusPrevRoot}
        onNextRoot={nav.focusNextRoot}
        onToggleCollapseAll={nav.toggleCollapseAll}
      />

      <CommentTree comments={detail.comments} actions={commentActions} />
    </>
  );
}

export function ItemPage(props: {
  readonly itemId: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const detailQuery = useQuery(
    trpc.items.detail.queryOptions({ id: props.itemId }),
  );
  const loaded = Loaded.fromQuery(detailQuery);
  const authenticated = props.viewer?.authenticated === true;

  useMarkStoryVisited(authenticated, detailQuery.data);
  const mutations = useItemMutations(props.itemId);
  const nav = useThreadNavigation(detailQuery.data);

  const onRequireLogin = () => {
    void navigate({ to: "/login" });
  };

  return (
    <div>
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
