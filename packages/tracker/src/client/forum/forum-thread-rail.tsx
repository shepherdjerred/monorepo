import { useMutation } from "@tanstack/react-query";
import { MorphLink } from "#client/routes/navigation.tsx";
import { Bell, BellOff, Pencil, Pin, Trash2 } from "lucide-react";
import {
  Button,
  DescriptionList,
  IconButton,
  Select,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import { queryClient, useTRPC, type BootstrapData } from "#client/data/api.ts";
import { eventsKey, issueKey } from "#client/data/cache.ts";
import { currentActor, useCurrentActor } from "#client/data/identity.ts";
import { StateIcon } from "#client/ui/icons.tsx";
import { MentionedIn } from "#client/ui/mentioned-in.tsx";
import { notify } from "#client/ui/toast.ts";
import { ActorChip, Swatch } from "#client/ui/ui.tsx";
import { useClaimForumPost, useRefreshForum, type PostDetail } from "./data.ts";
import { EmojiReactionBar, UpvoteButton } from "./forum-reactions.tsx";
import type { PromoteTarget } from "./forum-modals.tsx";
import { ScopeChips } from "./forum-row.tsx";

/**
 * The thread's own actions: upvote and reactions, following, pinning,
 * then editing and resolving it.
 */
export function ThreadEngagementBar({
  post,
  onEdit,
  onStateAction,
}: {
  post: PostDetail;
  onEdit: () => void;
  onStateAction: (mode: "resolve" | "reopen") => void;
}) {
  const trpc = useTRPC();
  const refresh = useRefreshForum();
  const vote = useMutation(
    trpc.forum.vote.mutationOptions({ onSuccess: () => refresh() }),
  );
  const react = useMutation(
    trpc.forum.react.mutationOptions({ onSuccess: () => refresh() }),
  );
  const subscribe = useMutation(
    trpc.forum.subscribe.mutationOptions({ onSuccess: () => refresh() }),
  );
  const pin = useMutation(
    trpc.forum.pin.mutationOptions({ onSuccess: () => refresh() }),
  );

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
        disabled={vote.isPending}
        onToggle={() => {
          vote.mutate({
            actor: currentActor(),
            id: post.id,
            remove: post.viewerVoted,
          });
        }}
      />
      <EmojiReactionBar
        reactions={post.reactions}
        disabled={react.isPending}
        onToggle={(emoji, remove) => {
          react.mutate({
            actor: currentActor(),
            id: post.id,
            emoji,
            remove,
          });
        }}
      />
      <Button
        aria-pressed={isSubscribed}
        disabled={subscribe.isPending}
        onClick={() => {
          subscribe.mutate({
            actor: currentActor(),
            id: post.id,
            mode: isSubscribed ? null : "subscribed",
          });
        }}
      >
        <Bell aria-hidden="true" />
        {isSubscribed ? "Subscribed" : "Subscribe"}
      </Button>
      <Button
        aria-pressed={isMuted}
        disabled={subscribe.isPending}
        onClick={() => {
          subscribe.mutate({
            actor: currentActor(),
            id: post.id,
            mode: isMuted ? null : "muted",
          });
        }}
      >
        <BellOff aria-hidden="true" />
        Mute
      </Button>
      <Button
        aria-pressed={post.pinnedAt !== null}
        disabled={pin.isPending}
        onClick={() => {
          pin.mutate({
            actor: currentActor(),
            id: post.id,
            pinned: post.pinnedAt === null,
          });
        }}
      >
        <Pin aria-hidden="true" />
        {post.pinnedAt === null ? "Pin" : "Pinned"}
      </Button>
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
    </div>
  );
}

const noProject = "__none__";

/** The thread's coordination facts beside it: owner, project, scopes, issues. */
export function ThreadPropertiesRail({
  post,
  bootstrap,
  onHandoff,
  onLinkIssue,
  onPromote,
}: {
  post: PostDetail;
  bootstrap: BootstrapData;
  onHandoff: () => void;
  onLinkIssue: () => void;
  onPromote: (target: PromoteTarget) => void;
}) {
  const trpc = useTRPC();
  const actor = useCurrentActor();
  const refresh = useRefreshForum();
  const claim = useClaimForumPost();

  const updateProject = useMutation(
    trpc.forum.update.mutationOptions({ onSuccess: () => refresh() }),
  );

  const unlinkIssue = useMutation(
    trpc.forum.unlinkIssue.mutationOptions({
      onSuccess: async (_updated, variables) => {
        await Promise.all([
          refresh(),
          queryClient.invalidateQueries({
            queryKey: issueKey(variables.issueIdentifier),
          }),
          queryClient.invalidateQueries({
            queryKey: eventsKey(variables.issueIdentifier),
          }),
        ]);
        notify(`Unlinked ${variables.issueIdentifier}`);
      },
    }),
  );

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
        <div className="forum-rail-buttons">
          <Button
            disabled={claim.isPending || post.owner?.key === actor.key}
            onClick={() => {
              claim.mutate({ actor: currentActor(), id: post.id });
            }}
          >
            Claim
          </Button>
          <Button onClick={onHandoff}>Handoff…</Button>
        </div>
      </div>
    ),
  };
  const project: DescriptionItem = {
    label: "Project",
    value: (
      <Select
        label="Project"
        fill
        disabled={updateProject.isPending}
        value={post.project?.slug ?? noProject}
        onValueChange={(value) => {
          updateProject.mutate({
            actor: currentActor(),
            id: post.id,
            expectedRevision: post.revision,
            projectSlug: value === noProject ? null : value,
          });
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
                <MorphLink
                  to={`/issues/${issue.identifier}`}
                  className="forum-linked-issue"
                >
                  <StateIcon
                    type={issue.state.type}
                    color={issue.state.color}
                  />
                  <span className="identifier">{issue.identifier}</span>
                  <span className="ui-truncate">{issue.title}</span>
                </MorphLink>
                <IconButton
                  icon={Trash2}
                  label={`Remove link to ${issue.identifier}`}
                  disabled={unlinkIssue.isPending}
                  onClick={() => {
                    unlinkIssue.mutate({
                      actor: currentActor(),
                      id: post.id,
                      issueIdentifier: issue.identifier,
                    });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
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
      <MentionedIn refId={post.identifier} />
    </aside>
  );
}
