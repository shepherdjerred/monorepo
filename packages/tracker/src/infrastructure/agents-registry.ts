import {
  createOptionalAgentsRegistryClient,
  type AgentsRegistryError,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import type { AgentLinkInput } from "@shepherdjerred/agent-identity/schema";
import type { ActorEnvelope } from "#shared/actor.ts";

export const DEFAULT_TRACKER_PUBLIC_ORIGIN =
  "https://tracker.tailnet-1a49.ts.net";
const SOURCE = "tracker";

export type TrackerAgentsReporterOptions = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly publicOrigin?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

export type TrackerEntityRef = {
  readonly identifier: string;
  readonly title: string;
};

export type TrackerAgentsReporter = {
  readonly enabled: boolean;
  recordIssueCreated: (
    actor: ActorEnvelope,
    issue: TrackerEntityRef,
    assigneeKey?: string | null,
  ) => void;
  recordIssueAssigned: (
    actor: ActorEnvelope,
    issue: TrackerEntityRef,
    assigneeKey: string,
  ) => void;
  recordIssueCommented: (actor: ActorEnvelope, issue: TrackerEntityRef) => void;
  recordForumPostCreated: (
    actor: ActorEnvelope,
    post: TrackerEntityRef,
    ownerKey?: string | null,
  ) => void;
  recordForumPostOwned: (
    actor: ActorEnvelope,
    post: TrackerEntityRef,
    ownerKey: string,
  ) => void;
  recordForumReplyCreated: (
    actor: ActorEnvelope,
    post: TrackerEntityRef,
  ) => void;
};

const noop = (): void => {
  // Disabled when AGENTS_API_URL is not configured.
};

export const NOOP_TRACKER_AGENTS_REPORTER: TrackerAgentsReporter = {
  enabled: false,
  recordIssueCreated: noop,
  recordIssueAssigned: noop,
  recordIssueCommented: noop,
  recordForumPostCreated: noop,
  recordForumPostOwned: noop,
  recordForumReplyCreated: noop,
};

function normalizeOrigin(origin: string | undefined): string {
  const trimmed = origin?.trim();
  const value =
    trimmed !== undefined && trimmed.length > 0
      ? trimmed
      : DEFAULT_TRACKER_PUBLIC_ORIGIN;
  return value.replace(/\/+$/u, "");
}

/**
 * Creates a best-effort reporter that pushes Tracker agent activity and links
 * to `packages/agents`. Returns a no-op reporter when `baseUrl` is unset.
 */
export function createTrackerAgentsReporter(
  options: TrackerAgentsReporterOptions = {},
): TrackerAgentsReporter {
  const client = createOptionalAgentsRegistryClient({
    ...options,
    service: SOURCE,
  });
  if (client === null) return NOOP_TRACKER_AGENTS_REPORTER;
  const origin = normalizeOrigin(options.publicOrigin);

  const issueLink = (
    issue: TrackerEntityRef,
    role: string,
  ): AgentLinkInput => ({
    kind: "tracker_issue",
    ref: issue.identifier,
    title: issue.title,
    url: `${origin}/issues/${issue.identifier}`,
    source: SOURCE,
    role,
  });

  const forumLink = (post: TrackerEntityRef, role: string): AgentLinkInput => ({
    kind: "forum_post",
    ref: post.identifier,
    title: post.title,
    url: `${origin}/forum/${post.identifier}`,
    source: SOURCE,
    role,
  });

  const pushActorAndLinks = (
    actor: ActorEnvelope,
    actorLinks: AgentLinkInput[],
    otherTarget?: { readonly agentKey: string; readonly link: AgentLinkInput },
  ): void => {
    const push = async (): Promise<void> => {
      await client.registerAgent({ agent: actor, source: SOURCE });
      const pending: Promise<unknown>[] = [];
      if (actorLinks.length > 0) {
        pending.push(
          client.upsertLinks({
            agentKey: actor.key,
            links: actorLinks,
            source: SOURCE,
          }),
        );
      }
      if (otherTarget !== undefined) {
        pending.push(
          client.upsertLinks({
            agentKey: otherTarget.agentKey,
            links: [otherTarget.link],
            source: SOURCE,
          }),
        );
      }
      await Promise.all(pending);
    };
    void push();
  };

  return {
    enabled: true,
    recordIssueCreated(actor, issue, assigneeKey) {
      const links = [issueLink(issue, "creator")];
      if (assigneeKey != null && assigneeKey === actor.key) {
        links.push(issueLink(issue, "assignee"));
        pushActorAndLinks(actor, links);
        return;
      }
      pushActorAndLinks(
        actor,
        links,
        assigneeKey == null
          ? undefined
          : { agentKey: assigneeKey, link: issueLink(issue, "assignee") },
      );
    },
    recordIssueAssigned(actor, issue, assigneeKey) {
      if (assigneeKey === actor.key) {
        pushActorAndLinks(actor, [issueLink(issue, "assignee")]);
        return;
      }
      pushActorAndLinks(actor, [], {
        agentKey: assigneeKey,
        link: issueLink(issue, "assignee"),
      });
    },
    recordIssueCommented(actor, issue) {
      pushActorAndLinks(actor, [issueLink(issue, "commenter")]);
    },
    recordForumPostCreated(actor, post, ownerKey) {
      const links = [forumLink(post, "creator")];
      if (ownerKey != null && ownerKey === actor.key) {
        links.push(forumLink(post, "owner"));
        pushActorAndLinks(actor, links);
        return;
      }
      pushActorAndLinks(
        actor,
        links,
        ownerKey == null
          ? undefined
          : { agentKey: ownerKey, link: forumLink(post, "owner") },
      );
    },
    recordForumPostOwned(actor, post, ownerKey) {
      if (ownerKey === actor.key) {
        pushActorAndLinks(actor, [forumLink(post, "owner")]);
        return;
      }
      pushActorAndLinks(actor, [], {
        agentKey: ownerKey,
        link: forumLink(post, "owner"),
      });
    },
    recordForumReplyCreated(actor, post) {
      pushActorAndLinks(actor, [forumLink(post, "replier")]);
    },
  };
}

export function createTrackerAgentsReporterFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  overrides: Pick<TrackerAgentsReporterOptions, "fetch" | "onError"> = {},
): TrackerAgentsReporter {
  return createTrackerAgentsReporter({
    baseUrl: env["AGENTS_API_URL"],
    token: env["AGENTS_SERVICE_TOKEN"],
    publicOrigin: env["TRACKER_PUBLIC_ORIGIN"],
    ...overrides,
  });
}
