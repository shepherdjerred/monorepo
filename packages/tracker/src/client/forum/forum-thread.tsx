import { useCallback, useRef, useState } from "react";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { useMutation } from "@tanstack/react-query";
import { Navigate, useParams } from "react-router";
import {
  Banner,
  Button,
  Field,
  FormActions,
  Section,
  State,
  Textarea,
} from "@shepherdjerred/console-ui";
import { api, queryClient, type BootstrapData } from "#client/data/api.ts";
import { currentActor, useCurrentActor } from "#client/data/identity.ts";
import { useShell } from "#client/shell/shell-context.ts";
import { Markdown } from "#client/ui/markdown.tsx";
import { ActivitySkeleton } from "#client/ui/skeleton.tsx";
import { AbsoluteTime, RelativeTime } from "#client/ui/time.tsx";
import { Avatar, ErrorNotice } from "#client/ui/ui.tsx";
import {
  errorMessage,
  forumPostKey,
  useRefreshForum,
  type PostDetail,
} from "./data.ts";
import { ForumAttachments } from "./forum-badges.tsx";
import { ForumKindChip, ForumPinnedChip, ForumStatus } from "./forum-chips.tsx";
import {
  HandoffNoticeModal,
  LinkIssueModal,
  PromoteToIssueModal,
  type PromoteTarget,
} from "./forum-modals.tsx";
import { ForumRepliesSection } from "./forum-replies.tsx";
import {
  ThreadEngagementBar,
  ThreadPropertiesRail,
} from "./forum-thread-rail.tsx";
import { PostDialog } from "./post-form.tsx";
import { useForumThread } from "./thread-query.ts";

/** Page-level news about the thread: its expiry and its resolution. */
function ThreadBanners({ post }: { post: PostDetail }) {
  return (
    <>
      {post.expiresAt !== null && (
        <Banner
          severity={post.expired ? "warning" : "info"}
          label={post.expired ? "Expired" : "Expires"}
        >
          <AbsoluteTime value={post.expiresAt} withTime />. Expiration does not
          confirm cleanup.
        </Banner>
      )}
      {post.resolutionNote !== null && (
        <Banner severity="ok" label="Resolved">
          <p>By {post.resolver?.name ?? "Unknown"}</p>
          <Markdown body={post.resolutionNote} />
        </Banner>
      )}
    </>
  );
}

/** The notice's exit condition and a question's accepted answer. */
function ThreadCallouts({ post }: { post: PostDetail }) {
  const acceptedReply =
    post.kind === "question" && post.acceptedReplyId !== null
      ? post.replies.find(
          (reply) => reply.id === post.acceptedReplyId && !reply.deleted,
        )
      : undefined;
  return (
    <>
      {post.exitCondition !== null && (
        <Section title="Exit condition">
          <div className="ui-section-body">
            <Markdown body={post.exitCondition} />
          </div>
        </Section>
      )}
      {acceptedReply !== undefined && (
        <Section
          title="Accepted answer"
          actions={
            <a href={`#reply-${acceptedReply.id}`} className="forum-jump-link">
              Jump to answer
            </a>
          }
        >
          <div className="ui-section-body forum-accepted">
            <div className="forum-byline">
              <Avatar actor={acceptedReply.author} decorative />
              <span className="ui-strong">{acceptedReply.author.name}</span>
            </div>
            <Markdown body={acceptedReply.body} />
          </div>
        </Section>
      )}
    </>
  );
}

function ResolutionForm({
  post,
  mode,
  onDone,
}: {
  post: PostDetail;
  mode: "resolve" | "reopen";
  onDone: () => void;
}) {
  const [note, setNote] = useState("");
  const [expectedRevision, setExpectedRevision] = useState(post.revision);
  const refresh = useRefreshForum();
  const mutateState = useMutation({
    mutationFn: () =>
      mode === "resolve"
        ? api.forum.resolve.mutate({
            actor: currentActor(),
            id: post.id,
            expectedRevision,
            note,
          })
        : api.forum.reopen.mutate({
            actor: currentActor(),
            id: post.id,
            expectedRevision,
          }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
    onError: () => {
      void refresh();
    },
  });
  return (
    <form
      className="forum-composer"
      aria-label={mode === "resolve" ? "Resolve post" : "Reopen post"}
      onSubmit={(event) => {
        event.preventDefault();
        mutateState.mutate();
      }}
    >
      <div className="forum-composer-fields">
        {mode === "resolve" ? (
          <Field label="Resolution evidence" id="forum-resolution-note">
            {(control) => (
              <Textarea
                {...control}
                required
                value={note}
                disabled={mutateState.isPending}
                placeholder="Record the verification or cleanup evidence…"
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            )}
          </Field>
        ) : (
          <p className="ui-muted">
            Reopen this post? An expired notice stays expired until its
            expiration is edited.
          </p>
        )}
        {mutateState.error !== null && (
          <div>
            <Button
              onClick={() => {
                setExpectedRevision(post.revision);
                mutateState.reset();
              }}
            >
              Use latest revision after reviewing changes
            </Button>
          </div>
        )}
      </div>
      {mutateState.error !== null && <ErrorNotice error={mutateState.error} />}
      <FormActions
        submit={mode === "resolve" ? "Resolve post" : "Reopen post"}
        pending={mutateState.isPending}
        cancel={<Button onClick={onDone}>Cancel</Button>}
      />
    </form>
  );
}

async function markPostReadAndRefresh(
  postId: string,
  refresh: () => Promise<unknown>,
) {
  try {
    await api.forum.markRead.mutate({ actor: currentActor(), id: postId });
    await refresh();
  } catch {
    // Best-effort read state sync.
  }
}

function ForumThreadModals({
  post,
  bootstrap,
  editing,
  setEditing,
  handoffOpen,
  setHandoffOpen,
  linkIssueOpen,
  setLinkIssueOpen,
  promoteTarget,
  setPromoteTarget,
}: {
  post: PostDetail;
  bootstrap: BootstrapData;
  editing: boolean;
  setEditing: (open: boolean) => void;
  handoffOpen: boolean;
  setHandoffOpen: (open: boolean) => void;
  linkIssueOpen: boolean;
  setLinkIssueOpen: (open: boolean) => void;
  promoteTarget: PromoteTarget | undefined;
  setPromoteTarget: (target: PromoteTarget | undefined) => void;
}) {
  return (
    <>
      <PostDialog
        title={`Edit ${post.identifier}`}
        open={editing}
        post={post}
        close={() => {
          setEditing(false);
        }}
      />
      {handoffOpen && (
        <HandoffNoticeModal
          open
          onClose={() => {
            setHandoffOpen(false);
          }}
          post={post}
          bootstrap={bootstrap}
        />
      )}
      {linkIssueOpen && (
        <LinkIssueModal
          open
          onClose={() => {
            setLinkIssueOpen(false);
          }}
          post={post}
        />
      )}
      {promoteTarget !== undefined && (
        <PromoteToIssueModal
          open
          onClose={() => {
            setPromoteTarget(undefined);
          }}
          post={post}
          target={promoteTarget}
          bootstrap={bootstrap}
        />
      )}
    </>
  );
}

/**
 * The opening post: where it stands, its title (an `<h2>`; the header bar
 * holds the page's `<h1>`), who wrote it, the body and its files.
 */
function ThreadHead({ post }: { post: PostDetail }) {
  return (
    <div className="forum-thread-head">
      <div className="ui-chips">
        <ForumStatus post={post} />
        {post.pinnedAt !== null && <ForumPinnedChip />}
        <ForumKindChip kind={post.kind} />
      </div>
      <h2 className="forum-thread-title">{post.title}</h2>
      <div className="forum-byline">
        <Avatar actor={post.creator} decorative />
        <span className="ui-strong">{post.creator.name}</span>
        <code className="identifier">{post.creator.key}</code>
        <RelativeTime value={post.createdAt} className="ui-muted" />
        {post.editedAt !== null && <span className="ui-muted">(edited)</span>}
      </div>
      <Markdown body={post.body} />
      <ForumAttachments files={post.attachments} />
    </div>
  );
}

function ForumThreadContent({
  post,
  bootstrap,
}: {
  post: PostDetail;
  bootstrap: BootstrapData;
}) {
  const actor = useCurrentActor();
  const refresh = useRefreshForum();
  const writable = bootstrap.writesEnabled;

  const [editing, setEditing] = useState(false);
  const [stateMode, setStateMode] = useState<"resolve" | "reopen">();
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [linkIssueOpen, setLinkIssueOpen] = useState(false);
  const [promoteTarget, setPromoteTarget] = useState<PromoteTarget>();

  const markedStampRef = useRef<string | undefined>(undefined);
  const stamp = `${post.id}:${post.lastActivityAt}:${actor.key}`;
  const markReadRef = useCallback(
    (element: HTMLElement | null) => {
      if (element === null || !writable || !post.unread) return;
      if (markedStampRef.current === stamp) return;
      markedStampRef.current = stamp;
      void markPostReadAndRefresh(post.id, refresh);
    },
    [writable, post.unread, post.id, stamp, refresh],
  );

  return (
    <div className="forum-thread" ref={markReadRef}>
      <ThreadBanners post={post} />
      <div className="forum-thread-grid">
        <div className="forum-thread-main">
          <ThreadHead post={post} />
          <ThreadEngagementBar
            post={post}
            writable={writable}
            onEdit={() => {
              setEditing(true);
            }}
            onStateAction={(mode) => {
              setStateMode((current) => (current === mode ? undefined : mode));
            }}
          />
          {writable && stateMode !== undefined && (
            <ResolutionForm
              key={`${post.id}:${stateMode}:${String(post.revision)}`}
              post={post}
              mode={stateMode}
              onDone={() => {
                setStateMode(undefined);
              }}
            />
          )}
          <ThreadCallouts post={post} />
          <ForumRepliesSection
            post={post}
            writable={writable}
            onPromote={setPromoteTarget}
          />
        </div>
        <ThreadPropertiesRail
          post={post}
          bootstrap={bootstrap}
          writable={writable}
          onHandoff={() => {
            setHandoffOpen(true);
          }}
          onLinkIssue={() => {
            setLinkIssueOpen(true);
          }}
          onPromote={setPromoteTarget}
        />
      </div>
      <ForumThreadModals
        post={post}
        bootstrap={bootstrap}
        editing={editing}
        setEditing={setEditing}
        handoffOpen={handoffOpen}
        setHandoffOpen={setHandoffOpen}
        linkIssueOpen={linkIssueOpen}
        setLinkIssueOpen={setLinkIssueOpen}
        promoteTarget={promoteTarget}
        setPromoteTarget={setPromoteTarget}
      />
    </div>
  );
}

export function ForumThreadPage() {
  const { bootstrap } = useShell();
  const actor = useCurrentActor();
  const rawIdentifier = useParams()["identifier"] ?? "";
  const detail = useForumThread(rawIdentifier, bootstrap.forumEnabled);

  if (!bootstrap.forumEnabled) {
    return <State kind="empty">The forum is currently disabled.</State>;
  }

  const state = Loaded.fromQueryOutcome(detail);
  if (state.status === "error") {
    return (
      <State
        kind="error"
        action={
          <Button
            onClick={() => {
              void detail.refetch();
            }}
          >
            Retry
          </Button>
        }
      >
        {errorMessage(state.errors[0].error)}
      </State>
    );
  }

  if (state.status === "loading") {
    return (
      <div className="reading-page">
        <ActivitySkeleton />
      </div>
    );
  }

  const post = state.data;
  if (rawIdentifier !== post.identifier) {
    queryClient.setQueryData<QueryOutcome<PostDetail>>(
      forumPostKey(post.identifier, actor.key),
      (current): QueryOutcome<PostDetail> =>
        current ?? { kind: "data", value: post },
    );
    return <Navigate replace to={`/forum/${post.identifier}`} />;
  }

  return (
    <>
      {state.status === "degraded" && (
        <Banner severity="warning" role="status">
          Showing the last available thread. The refresh failed.
        </Banner>
      )}
      <ForumThreadContent post={post} bootstrap={bootstrap} />
    </>
  );
}
