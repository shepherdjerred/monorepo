import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { Bell, BellOff, Pencil, Pin, Trash2 } from "lucide-react";
import {
  Button,
  DescriptionList,
  IconButton,
  Select,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import type { ForumEmoji } from "#shared/forum.ts";
import { api, queryClient, type BootstrapData } from "#client/data/api.ts";
import { eventsKey, issueKey } from "#client/data/cache.ts";
import { currentActor, useCurrentActor } from "#client/data/identity.ts";
import { useViewTransitions } from "#client/feedback/motion.ts";
import { StateIcon } from "#client/ui/icons.tsx";
import { notify, notifyError } from "#client/ui/toast.ts";
import { ActorChip, Swatch } from "#client/ui/ui.tsx";
import { useRefreshForum, type PostDetail } from "./data.ts";
import { EmojiReactionBar, UpvoteButton } from "./forum-reactions.tsx";
import type { PromoteTarget } from "./forum-modals.tsx";
import { ScopeChips } from "./forum-row.tsx";

/**
 * The thread's own actions: upvote and reactions, following, pinning,
 * then editing and resolving it.
 */
export function ThreadEngagementBar({
  post,
  writable,
  onEdit,
  onStateAction,
}: {
  post: PostDetail;
  writable: boolean;
  onEdit: () => void;
  onStateAction: (mode: "resolve" | "reopen") => void;
}) {
  const refresh = useRefreshForum();
  const vote = useMutation({
    mutationFn: () =>
      api.forum.vote.mutate({
        actor: currentActor(),
        id: post.id,
        remove: post.viewerVoted,
      }),
    onSuccess: () => refresh(),
  });
  const react = useMutation({
    mutationFn: ({ emoji, remove }: { emoji: ForumEmoji; remove: boolean }) =>
      api.forum.react.mutate({
        actor: currentActor(),
        id: post.id,
        emoji,
        remove,
      }),
    onSuccess: () => refresh(),
  });
  const subscribe = useMutation({
    mutationFn: (mode: "subscribed" | "muted" | null) =>
      api.forum.subscribe.mutate({
        actor: currentActor(),
        id: post.id,
        mode,
      }),
    onSuccess: () => refresh(),
  });
  const pin = useMutation({
    mutationFn: () =>
      api.forum.pin.mutate({
        actor: currentActor(),
        id: post.id,
        pinned: post.pinnedAt === null,
      }),
    onSuccess: () => refresh(),
  });

  const isSubscribed = post.viewerSubscription === "subscribed";
  const isMuted = post.viewerSubscription === "muted";

  return (
    <div
      className="ui-toolbar forum-thread-actions"
      role="group"
      aria-label="Thread actions"
    >
      <UpvoteButton
        voted={post.viewerVoted}
        count={post.voteCount}
        disabled={!writable || vote.isPending}
        onToggle={() => {
          vote.mutate();
        }}
      />
      <EmojiReactionBar
        reactions={post.reactions}
        writable={writable}
        disabled={react.isPending}
        onToggle={(emoji, remove) => {
          react.mutate({ emoji, remove });
        }}
      />
      <Button
        aria-pressed={isSubscribed}
        disabled={!writable || subscribe.isPending}
        onClick={() => {
          subscribe.mutate(isSubscribed ? null : "subscribed");
        }}
      >
        <Bell aria-hidden="true" />
        {isSubscribed ? "Subscribed" : "Subscribe"}
      </Button>
      <Button
        aria-pressed={isMuted}
        disabled={!writable || subscribe.isPending}
        onClick={() => {
          subscribe.mutate(isMuted ? null : "muted");
        }}
      >
        <BellOff aria-hidden="true" />
        Mute
      </Button>
      <Button
        aria-pressed={post.pinnedAt !== null}
        disabled={!writable || pin.isPending}
        onClick={() => {
          pin.mutate();
        }}
      >
        <Pin aria-hidden="true" />
        {post.pinnedAt === null ? "Pin" : "Pinned"}
      </Button>
      {writable && (
        <div className="ui-toolbar-end forum-thread-actions-end">
          <Button onClick={onEdit}>
            <Pencil aria-hidden="true" />
            Edit post
          </Button>
          {post.state === "open" ? (
            <Button
              onClick={() => {
                onStateAction("resolve");
              }}
            >
              Resolve
            </Button>
          ) : (
            <Button
              onClick={() => {
                onStateAction("reopen");
              }}
            >
              Reopen
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const noProject = "__none__";

/** The thread's coordination facts beside it: owner, project, scopes, issues. */
export function ThreadPropertiesRail({
  post,
  bootstrap,
  writable,
  onHandoff,
  onLinkIssue,
  onPromote,
}: {
  post: PostDetail;
  bootstrap: BootstrapData;
  writable: boolean;
  onHandoff: () => void;
  onLinkIssue: () => void;
  onPromote: (target: PromoteTarget) => void;
}) {
  const actor = useCurrentActor();
  const refresh = useRefreshForum();
  const viewTransition = useViewTransitions();

  const claim = useMutation({
    mutationFn: () =>
      api.forum.claim.mutate({ actor: currentActor(), id: post.id }),
    onSuccess: async (updated) => {
      await refresh();
      notify(`Claimed ${updated.identifier}`);
    },
    onError: (error) => {
      notifyError(error instanceof Error ? error.message : "Failed to claim");
    },
  });

  const updateProject = useMutation({
    mutationFn: (slug: string | null) =>
      api.forum.update.mutate({
        actor: currentActor(),
        id: post.id,
        expectedRevision: post.revision,
        projectSlug: slug,
      }),
    onSuccess: () => refresh(),
  });

  const unlinkIssue = useMutation({
    mutationFn: (issueIdentifier: string) =>
      api.forum.unlinkIssue.mutate({
        actor: currentActor(),
        id: post.id,
        issueIdentifier,
      }),
    onSuccess: async (_updated, issueIdentifier) => {
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({ queryKey: issueKey(issueIdentifier) }),
        queryClient.invalidateQueries({ queryKey: eventsKey(issueIdentifier) }),
      ]);
      notify(`Unlinked ${issueIdentifier}`);
    },
  });

  const activeProjects = bootstrap.projects.filter(
    ({ archivedAt }) => archivedAt === null,
  );

  const owner: DescriptionItem = {
    label: "Coordination owner",
    value: (
      <div className="forum-rail-value">
        {post.owner === null ? (
          <span className="ui-muted">Unclaimed</span>
        ) : (
          <ActorChip actor={post.owner} />
        )}
        {writable && (
          <div className="forum-rail-buttons">
            <Button
              disabled={claim.isPending || post.owner?.key === actor.key}
              onClick={() => {
                claim.mutate();
              }}
            >
              Claim
            </Button>
            <Button onClick={onHandoff}>Handoff…</Button>
          </div>
        )}
      </div>
    ),
  };
  const project: DescriptionItem = {
    label: "Project",
    value: (
      <Select
        label="Project"
        fill
        disabled={!writable || updateProject.isPending}
        value={post.project?.slug ?? noProject}
        onValueChange={(value) => {
          updateProject.mutate(value === noProject ? null : value);
        }}
        options={[
          { value: noProject, label: "No project" },
          ...activeProjects.map((item) => ({
            value: item.slug,
            label: item.name,
            icon: <Swatch color={item.color} />,
          })),
        ]}
      />
    ),
  };
  const scopes: DescriptionItem = {
    label: "Scopes",
    value: (
      <span className="ui-chips">
        <ScopeChips scopes={post.scopes} />
      </span>
    ),
  };
  const linked: DescriptionItem = {
    label: "Linked issues",
    value: (
      <div className="forum-rail-value">
        {post.linkedIssues.length === 0 ? (
          <span className="ui-muted">No linked issues</span>
        ) : (
          <ul className="forum-linked-issues" aria-label="Linked issues">
            {post.linkedIssues.map((issue) => (
              <li key={issue.id}>
                <Link
                  to={`/issues/${issue.identifier}`}
                  viewTransition={viewTransition}
                  className="forum-linked-issue"
                >
                  <StateIcon
                    type={issue.state.type}
                    color={issue.state.color}
                  />
                  <span className="identifier">{issue.identifier}</span>
                  <span className="ui-truncate">{issue.title}</span>
                </Link>
                {writable && (
                  <IconButton
                    icon={Trash2}
                    label={`Remove link to ${issue.identifier}`}
                    disabled={unlinkIssue.isPending}
                    onClick={() => {
                      unlinkIssue.mutate(issue.identifier);
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {writable && (
          <div className="forum-rail-buttons">
            <Button onClick={onLinkIssue}>+ Link issue</Button>
            <Button
              onClick={() => {
                onPromote({ sourceBody: post.body });
              }}
            >
              Promote to issue…
            </Button>
          </div>
        )}
      </div>
    ),
  };

  return (
    <aside className="forum-rail" aria-label="Thread properties">
      <DescriptionList
        layout="rail"
        items={[
          ...(post.kind === "notice" ? [owner] : []),
          project,
          scopes,
          linked,
        ]}
      />
    </aside>
  );
}
