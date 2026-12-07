import {
  AgentKeySchema,
  AgentKindSchema,
  AgentMetadataSchema,
  type AgentEnvelopeInput,
  type AgentKind,
} from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type { AgentsClient } from "./client.ts";
import type { ExtendedAgentLinkInput } from "@shepherdjerred/agent-identity/registry-contract";

export type BackfillTrackerActor = {
  readonly key: string;
  readonly kind: string;
  readonly name: string;
  readonly lastSeenAt?: string | Date | undefined;
  readonly metadata?: Record<string, unknown> | undefined;
};

export type BackfillTrackerIssue = {
  readonly identifier: string;
  readonly title: string;
  readonly creator: BackfillTrackerActor;
  readonly assignee?: BackfillTrackerActor | null | undefined;
};

export type BackfillTrackerForumPost = {
  readonly identifier: string;
  readonly title: string;
  readonly creator: BackfillTrackerActor;
  readonly owner?: BackfillTrackerActor | null | undefined;
};

export type BackfillIncident = {
  readonly ref: string;
  readonly title: string;
  readonly status?: string | undefined;
  readonly declaredBy?: BackfillTrackerActor | null | undefined;
  readonly commander?: BackfillTrackerActor | null | undefined;
};

export type BackfillArtifact = {
  readonly id: string;
  readonly title: string;
  readonly boardSlug?: string | undefined;
  readonly publisherKey?: string | undefined;
  readonly publisherName?: string | undefined;
  readonly publisherKind?: string | undefined;
};

export type BackfillSources = {
  readonly trackerUrl: string;
  readonly hubUrl: string;
  readonly artifactsUrl: string;
  readonly listActors: () => Promise<readonly BackfillTrackerActor[]>;
  readonly listIssues: (
    limit: number,
  ) => Promise<readonly BackfillTrackerIssue[]>;
  readonly listForumPosts: (
    limit: number,
  ) => Promise<readonly BackfillTrackerForumPost[]>;
  readonly listIncidents: (
    limit: number,
  ) => Promise<readonly BackfillIncident[]>;
  readonly listArtifacts: (
    limit: number,
  ) => Promise<readonly BackfillArtifact[]>;
};

export type BackfillOptions = {
  readonly dryRun?: boolean | undefined;
  readonly limit?: number | undefined;
};

export type BackfillReport = {
  readonly dryRun: boolean;
  readonly agentsRegistered: number;
  readonly linksUpserted: number;
  readonly sources: {
    readonly trackerActors: number;
    readonly trackerIssues: number;
    readonly forumPosts: number;
    readonly incidents: number;
    readonly artifacts: number;
  };
  readonly warnings: readonly string[];
};

const MetadataRecordSchema = z.record(z.string(), z.unknown());

type Accumulator = {
  readonly agents: Map<string, AgentEnvelopeInput>;
  readonly linksByAgent: Map<string, ExtendedAgentLinkInput[]>;
};

function safeAgentEnvelope(
  actor: BackfillTrackerActor,
): AgentEnvelopeInput | null {
  if (!AgentKeySchema.safeParse(actor.key).success) return null;
  const kindParsed = AgentKindSchema.safeParse(actor.kind);
  const kind: AgentKind = kindParsed.success ? kindParsed.data : "agent";
  const name = actor.name.trim() || actor.key;
  const rawMeta = MetadataRecordSchema.safeParse(actor.metadata);
  const cleanedMeta: Record<string, unknown> = {};
  if (rawMeta.success) {
    const allowedKeys = new Set(Object.keys(AgentMetadataSchema.shape));
    for (const [key, value] of Object.entries(rawMeta.data)) {
      if (value !== undefined && value !== null && allowedKeys.has(key)) {
        cleanedMeta[key] = value;
      }
    }
  }
  const metaParsed = AgentMetadataSchema.safeParse(cleanedMeta);
  return {
    key: actor.key,
    kind,
    name: name.slice(0, 200),
    metadata: metaParsed.success ? metaParsed.data : {},
  };
}

function addActor(
  acc: Accumulator,
  actor: BackfillTrackerActor | null | undefined,
): string | null {
  if (actor === null || actor === undefined) return null;
  const envelope = safeAgentEnvelope(actor);
  if (envelope === null) return null;
  if (!acc.agents.has(envelope.key)) {
    acc.agents.set(envelope.key, envelope);
  }
  return envelope.key;
}

function addLink(
  acc: Accumulator,
  agentKey: string | null,
  link: ExtendedAgentLinkInput,
): void {
  if (agentKey === null) return;
  const list = acc.linksByAgent.get(agentKey) ?? [];
  const exists = list.some(
    (item) =>
      item.kind === link.kind &&
      item.ref === link.ref &&
      item.role === link.role,
  );
  if (!exists) {
    list.push(link);
    acc.linksByAgent.set(agentKey, list);
  }
}

async function fetchOrWarn<T>(
  label: string,
  loader: () => Promise<readonly T[]>,
  warnings: string[],
): Promise<readonly T[]> {
  try {
    return await loader();
  } catch (error: unknown) {
    warnings.push(
      `${label} unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

function collectIssueLinks(
  acc: Accumulator,
  trackerUrl: string,
  issues: readonly BackfillTrackerIssue[],
): void {
  const base = trackerUrl.replace(/\/+$/u, "");
  for (const issue of issues) {
    const url = `${base}/issues/${issue.identifier}`;
    addLink(acc, addActor(acc, issue.creator), {
      kind: "tracker_issue",
      ref: issue.identifier,
      role: "creator",
      title: issue.title,
      url,
      source: "backfill:tracker",
    });
    addLink(acc, addActor(acc, issue.assignee), {
      kind: "tracker_issue",
      ref: issue.identifier,
      role: "assignee",
      title: issue.title,
      url,
      source: "backfill:tracker",
    });
  }
}

function collectForumLinks(
  acc: Accumulator,
  trackerUrl: string,
  posts: readonly BackfillTrackerForumPost[],
): void {
  const base = trackerUrl.replace(/\/+$/u, "");
  for (const post of posts) {
    const url = `${base}/forum/${post.identifier}`;
    addLink(acc, addActor(acc, post.creator), {
      kind: "forum_post",
      ref: post.identifier,
      role: "creator",
      title: post.title,
      url,
      source: "backfill:forum",
    });
    addLink(acc, addActor(acc, post.owner), {
      kind: "forum_post",
      ref: post.identifier,
      role: "owner",
      title: post.title,
      url,
      source: "backfill:forum",
    });
  }
}

function collectIncidentLinks(
  acc: Accumulator,
  hubUrl: string,
  incidents: readonly BackfillIncident[],
): void {
  const base = hubUrl.replace(/\/+$/u, "");
  for (const incident of incidents) {
    const url = `${base}/incidents/${incident.ref}`;
    const statusProp =
      incident.status === undefined ? {} : { status: incident.status };
    addLink(acc, addActor(acc, incident.declaredBy), {
      kind: "incident",
      ref: incident.ref,
      role: "creator",
      title: incident.title,
      url,
      ...statusProp,
      source: "backfill:incidents",
    });
    addLink(acc, addActor(acc, incident.commander), {
      kind: "incident",
      ref: incident.ref,
      role: "commander",
      title: incident.title,
      url,
      ...statusProp,
      source: "backfill:incidents",
    });
  }
}

function collectArtifactLinks(
  acc: Accumulator,
  artifactsUrl: string,
  artifacts: readonly BackfillArtifact[],
): void {
  const base = artifactsUrl.replace(/\/+$/u, "");
  for (const artifact of artifacts) {
    if (artifact.publisherKey === undefined) continue;
    const publisherKey = addActor(acc, {
      key: artifact.publisherKey,
      kind: artifact.publisherKind ?? "agent",
      name: artifact.publisherName ?? artifact.publisherKey,
    });
    addLink(acc, publisherKey, {
      kind: "artifact",
      ref: artifact.id,
      role: "publisher",
      title: artifact.title,
      url: `${base}/a/${artifact.id}`,
      source: "backfill:artifacts",
      ...(artifact.boardSlug === undefined
        ? {}
        : { metadata: { boardSlug: artifact.boardSlug } }),
    });
  }
}

export async function runAgentsBackfill(
  sources: BackfillSources,
  client: Pick<AgentsClient, "register">,
  options: BackfillOptions = {},
): Promise<BackfillReport> {
  const dryRun = options.dryRun === true;
  const limit = options.limit ?? 200;
  const warnings: string[] = [];
  const acc: Accumulator = { agents: new Map(), linksByAgent: new Map() };

  const [trackerActors, trackerIssues, forumPosts, incidents, artifacts] =
    await Promise.all([
      fetchOrWarn("Tracker actors", () => sources.listActors(), warnings),
      fetchOrWarn("Tracker issues", () => sources.listIssues(limit), warnings),
      fetchOrWarn(
        "Tracker forum posts",
        () => sources.listForumPosts(limit),
        warnings,
      ),
      fetchOrWarn(
        "Hub incidents",
        () => sources.listIncidents(limit),
        warnings,
      ),
      fetchOrWarn("Artifacts", () => sources.listArtifacts(limit), warnings),
    ]);

  for (const actor of trackerActors.slice(0, limit)) addActor(acc, actor);
  collectIssueLinks(acc, sources.trackerUrl, trackerIssues);
  collectForumLinks(acc, sources.trackerUrl, forumPosts);
  collectIncidentLinks(acc, sources.hubUrl, incidents);
  collectArtifactLinks(acc, sources.artifactsUrl, artifacts);

  let agentsRegistered = 0;
  let linksUpserted = 0;
  for (const [key, agent] of acc.agents.entries()) {
    const links = acc.linksByAgent.get(key) ?? [];
    if (dryRun) {
      agentsRegistered += 1;
      linksUpserted += links.length;
      continue;
    }
    try {
      const res = await client.register({
        agent,
        source: "backfill",
        ...(links.length === 0 ? {} : { links: links.slice(0, 200) }),
      });
      agentsRegistered += 1;
      linksUpserted += res.linksUpserted;
    } catch (error: unknown) {
      warnings.push(
        `Failed to backfill ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    dryRun,
    agentsRegistered,
    linksUpserted,
    sources: {
      trackerActors: trackerActors.length,
      trackerIssues: trackerIssues.length,
      forumPosts: forumPosts.length,
      incidents: incidents.length,
      artifacts: artifacts.length,
    },
    warnings,
  };
}
