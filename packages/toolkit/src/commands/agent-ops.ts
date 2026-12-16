import path from "node:path";
import {
  AgentKeySchema,
  AgentLinkKindSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLinkKind,
} from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import {
  runAgentsBackfill,
  type BackfillReport,
  type BackfillSources,
} from "#lib/agent/backfill.ts";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import type { AgentsClient } from "#lib/agent/client.ts";
import type {
  AgentOrphansOutput,
  AgentOwnership,
  OrphanKind,
} from "@shepherdjerred/agent-identity/ownership-contract";
import type {
  AgentLink,
  AgentPlanContentOutput,
  AgentProfile,
  AgentTranscriptOutput,
  DiscoverAgentsOutput,
  ExtendedAgentLinkInput,
  ListAgentsOutput,
} from "@shepherdjerred/agent-identity/registry-contract";
import { HerdrClient, type HerdrLocation } from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  recordRegisteredPlan,
} from "#lib/agent/state.ts";
import type { Actor as ArtifactsActor } from "@shepherdjerred/artifacts/contract";
import { detectArtifactsActor } from "#lib/artifacts/actor.ts";
import { createArtifactsClient } from "#lib/artifacts/client.ts";
import { incidentsApi } from "#lib/incidents/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { actorContext, detectAgentEnvelope } from "#lib/tracker/actor.ts";
import { trackerClient, trackerUrl } from "#lib/tracker/client.ts";
import type { IdentityOptions } from "#lib/tracker/context.ts";
import { claudeModel } from "#lib/tracker/model.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export type AgentRegistryReadPort = Pick<
  AgentsClient,
  | "list"
  | "discover"
  | "byKey"
  | "resolveTarget"
  | "transcript"
  | "planContent"
  | "listPlans"
>;

export type AgentRegistryLinkPort = Pick<
  AgentsClient,
  "register" | "upsertLinks" | "byKey" | "resolveTarget"
>;

function mergeHerdrMetadata(
  envelope: AgentEnvelope,
  detail: Awaited<ReturnType<HerdrClient["get"]>>,
  loc: HerdrLocation | undefined,
): AgentEnvelope {
  const candidates: Readonly<Record<string, string | null | undefined>> = {
    hcAddress: detail?.address,
    herdrSpace: loc?.spaceId ?? detail?.space,
    herdrSpaceName: loc?.spaceName,
    herdrTab: loc?.tabId ?? detail?.tab,
    herdrTabName: loc?.tabName,
    herdrPane: loc?.pane,
  };
  const extra: Record<string, string> = {};
  for (const [key, value] of Object.entries(candidates)) {
    if (value !== undefined && value !== null) extra[key] = value;
  }
  return { ...envelope, metadata: { ...envelope.metadata, ...extra } };
}

/** Detects the current process's canonical `AgentEnvelope`, enriched with live Herdr details. */
export async function detectCurrentAgent(
  options: IdentityOptions = {},
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  herdr: Pick<HerdrClient, "get" | "locations"> = new HerdrClient(),
): Promise<AgentEnvelope> {
  const config = await loadToolkitConfig();
  const model = await claudeModel(env);
  const overrideEnv: Record<string, string | undefined> = { ...env };
  if (options["actor-key"] !== undefined) {
    overrideEnv["TRACKER_ACTOR_KEY"] = options["actor-key"];
  }
  if (options["actor-kind"] !== undefined) {
    overrideEnv["TRACKER_ACTOR_KIND"] = options["actor-kind"];
  }
  if (options["actor-name"] !== undefined) {
    overrideEnv["TRACKER_ACTOR_NAME"] = options["actor-name"];
  }
  const envelope = detectAgentEnvelope(overrideEnv, {
    ...actorContext(await config.value("trackerActorName")),
    ...(model === undefined ? {} : { model }),
  });

  const terminal = envelope.metadata.hcTerminal;
  if (terminal === undefined || terminal === "") return envelope;

  const [detail, locations] = await Promise.all([
    herdr.get(terminal).catch(() => null),
    herdr.locations().catch(() => new Map<string, HerdrLocation>()),
  ]);
  const address = detail?.address ?? envelope.metadata.hcAddress ?? terminal;
  return mergeHerdrMetadata(envelope, detail, locations.get(address));
}

export async function resolveAgentKeyForTarget(
  client: Pick<AgentsClient, "resolveTarget">,
  target: string,
): Promise<string> {
  const resolved = await client.resolveTarget({ target });
  if (resolved.primaryAgent !== null) return resolved.primaryAgent.key;
  if (AgentKeySchema.safeParse(target).success) return target;
  throw new Error(`No agent found for target "${target}"`);
}

export async function agentOwnership(
  client: Pick<AgentsClient, "ownership">,
  key: AgentKey,
): Promise<AgentOwnership> {
  return client.ownership({ key });
}

export async function agentOrphans(
  client: Pick<AgentsClient, "orphans">,
  options: {
    readonly kind: OrphanKind;
    readonly limit?: number | undefined;
  },
): Promise<AgentOrphansOutput> {
  return client.orphans({
    kind: options.kind,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

export async function agentList(
  client: Pick<AgentsClient, "list">,
  options: {
    readonly active?: boolean | undefined;
    readonly machine?: string | undefined;
    readonly harness?: string | undefined;
    readonly limit?: number | undefined;
  } = {},
): Promise<ListAgentsOutput> {
  return client.list({
    ...(options.active === true ? { activeOnly: true } : {}),
    ...(options.machine === undefined ? {} : { machine: options.machine }),
    ...(options.harness === undefined ? {} : { harness: options.harness }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

export async function agentDiscover(
  client: Pick<AgentsClient, "discover">,
  query: string,
  options: {
    readonly active?: boolean | undefined;
    readonly limit?: number | undefined;
  } = {},
): Promise<DiscoverAgentsOutput> {
  return client.discover({
    query,
    includeHistorical: options.active !== true,
    includeTranscripts: true,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });
}

export async function agentShow(
  client: AgentRegistryReadPort,
  target: string,
  options: {
    readonly transcript?: boolean | undefined;
    readonly plans?: boolean | undefined;
  } = {},
): Promise<{
  readonly profile: AgentProfile;
  readonly transcript?: AgentTranscriptOutput | undefined;
  readonly planContents?: readonly AgentPlanContentOutput[] | undefined;
}> {
  const key = await resolveAgentKeyForTarget(client, target);
  const profile = await client.byKey({ key });
  const transcript =
    options.transcript === true
      ? await client.transcript({ agentKey: profile.agent.key })
      : undefined;
  let planContents: AgentPlanContentOutput[] | undefined;
  if (options.plans === true && profile.plans.length > 0) {
    planContents = [];
    for (const plan of profile.plans) {
      const content = await client
        .planContent({ planId: plan.id })
        .catch(() => null);
      if (content !== null) planContents.push(content);
    }
  }
  return {
    profile,
    ...(transcript === undefined ? {} : { transcript }),
    ...(planContents === undefined ? {} : { planContents }),
  };
}

export async function agentTranscript(
  client: Pick<AgentsClient, "resolveTarget" | "transcript">,
  target: string,
  options: { readonly tail?: number | undefined } = {},
): Promise<AgentTranscriptOutput> {
  const key = await resolveAgentKeyForTarget(client, target);
  const result = await client.transcript({ agentKey: key });
  return options.tail === undefined || options.tail <= 0
    ? result
    : { ...result, messages: result.messages.slice(-options.tail) };
}

export async function agentPlan(
  client: Pick<AgentsClient, "resolveTarget" | "listPlans" | "planContent">,
  target: string,
): Promise<AgentPlanContentOutput> {
  if (UUID_RE.test(target)) return client.planContent({ planId: target });
  const key = await resolveAgentKeyForTarget(client, target);
  const { items } = await client.listPlans({ agentKey: key, limit: 20 });
  const latest = items[0];
  if (latest === undefined)
    throw new Error(`No preserved plan found for ${key}`);
  return client.planContent({ planId: latest.id });
}

export async function agentLinkAdd(
  client: AgentRegistryLinkPort,
  input: {
    readonly kind: string;
    readonly refId: string;
    readonly role?: string | undefined;
    readonly title?: string | undefined;
    readonly url?: string | undefined;
    readonly planPath?: string | undefined;
    readonly agent?: AgentEnvelope | undefined;
    readonly agentKey?: string | undefined;
    readonly plansFile?: string | undefined;
    readonly now?: (() => Date) | undefined;
  },
): Promise<{
  readonly agentKey: string;
  readonly linksAdded: number;
  readonly planRecorded: string | null;
}> {
  const kind: AgentLinkKind = AgentLinkKindSchema.parse(input.kind);
  const links: ExtendedAgentLinkInput[] = [
    {
      kind,
      ref: input.refId,
      ...(input.role === undefined ? {} : { role: input.role }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.url === undefined ? {} : { url: input.url }),
      source: "toolkit:agent-link",
    },
  ];

  const resolvedPlanPath =
    input.planPath === undefined ? null : path.resolve(input.planPath);
  if (
    resolvedPlanPath !== null &&
    (kind !== "plan" || path.resolve(input.refId) !== resolvedPlanPath)
  ) {
    const planTitle =
      input.title ??
      path.basename(resolvedPlanPath, path.extname(resolvedPlanPath));
    links.push({
      kind: "plan",
      ref: resolvedPlanPath,
      role: input.role ?? "plan",
      title: planTitle,
      source: "toolkit:agent-link",
    });
  }

  let agentKey: string;
  if (input.agent !== undefined && input.agentKey === undefined) {
    agentKey = input.agent.key;
    await client.register({
      agent: input.agent,
      links,
      source: "toolkit:agent-link",
    });
  } else {
    agentKey = input.agentKey ?? input.agent?.key ?? "";
    if (!AgentKeySchema.safeParse(agentKey).success) {
      throw new Error("A valid agent key is required to register a link");
    }
    await client.upsertLinks({ agentKey, links, source: "toolkit:agent-link" });
  }

  if (resolvedPlanPath !== null) {
    const plansFile = input.plansFile ?? defaultAgentReporterPaths().plansFile;
    await recordRegisteredPlan(plansFile, {
      path: resolvedPlanPath,
      agentKey,
      ...(input.title === undefined ? {} : { title: input.title }),
      recordedAt: (input.now ?? (() => new Date()))().toISOString(),
    });
  }

  return { agentKey, linksAdded: links.length, planRecorded: resolvedPlanPath };
}

export async function agentLinkList(
  client: Pick<AgentsClient, "resolveTarget" | "byKey">,
  target: string,
): Promise<{
  readonly agentKey: string;
  readonly links: readonly AgentLink[];
}> {
  const key = await resolveAgentKeyForTarget(client, target);
  const profile = await client.byKey({ key });
  return { agentKey: profile.agent.key, links: profile.links };
}

const BackfillActorLikeSchema = z.looseObject({
  key: z.string(),
  kind: z.string(),
  name: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function parseActorField(raw: unknown) {
  const parsed = BackfillActorLikeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function buildLiveBackfillSources(
  options: {
    readonly trackerUrl?: string | undefined;
    readonly hubUrl?: string | undefined;
    readonly artifactsUrl?: string | undefined;
  } = {},
): Promise<BackfillSources> {
  const config = await loadToolkitConfig();
  const tUrl = trackerUrl(
    options.trackerUrl ?? (await config.value("trackerUrl")),
  );
  const hUrl = options.hubUrl ?? (await config.value("opsDashboardUrl"));
  const aUrl = options.artifactsUrl ?? (await config.value("artifactsUrl"));

  const tracker = trackerClient(tUrl);
  const incidents = incidentsApi(hUrl);
  const actorName = await config.value("trackerActorName");
  let detectedArtifactsActor: ArtifactsActor | null;
  try {
    detectedArtifactsActor = await detectArtifactsActor(Bun.env, actorName);
  } catch {
    detectedArtifactsActor = null;
  }
  // Artifacts requires an agent or runner actor in X-Artifacts-Actor for CLI calls.
  const artifactsActor: ArtifactsActor =
    detectedArtifactsActor !== null && detectedArtifactsActor.kind !== "human"
      ? detectedArtifactsActor
      : {
          key: "runner:toolkit-agent-backfill",
          kind: "runner",
          name: "toolkit-agent-backfill",
          metadata: {},
        };
  const artifacts = createArtifactsClient({
    baseUrl: aUrl,
    actor: artifactsActor,
  });

  return {
    trackerUrl: tUrl,
    hubUrl: hUrl,
    artifactsUrl: aUrl,
    listActors: async () => {
      const actors = await tracker.actors.list.query();
      return actors
        .map((item) => parseActorField(item))
        .filter((item) => item !== null);
    },
    listIssues: async (limit) => {
      const page = await tracker.issues.list.query({
        includeArchived: true,
        limit: Math.min(limit, 500),
      });
      return page.items.flatMap((issue) => {
        const creator = parseActorField(issue.creator);
        return creator === null
          ? []
          : [
              {
                identifier: issue.identifier,
                title: issue.title,
                creator,
                assignee: parseActorField(issue.assignee),
              },
            ];
      });
    },
    listForumPosts: async (limit) => {
      const collected: {
        identifier: string;
        title: string;
        creator: NonNullable<ReturnType<typeof parseActorField>>;
        owner: ReturnType<typeof parseActorField>;
      }[] = [];
      let cursor: string | undefined;
      while (collected.length < limit) {
        const pageLimit = Math.min(limit - collected.length, 100);
        const page = await tracker.forum.list.query({
          state: "all",
          limit: pageLimit,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const post of page.items) {
          const creator = parseActorField(post.creator);
          if (creator === null) continue;
          collected.push({
            identifier: post.identifier,
            title: post.title,
            creator,
            owner: parseActorField(post.owner),
          });
        }
        if (page.nextCursor === null || page.items.length === 0) break;
        cursor = page.nextCursor;
      }
      return collected.slice(0, limit);
    },
    listIncidents: async (limit) => {
      const list = await incidents.list({ limit: Math.min(limit, 200) });
      return list.map((inc) => ({
        ref: inc.identifier,
        title: inc.title,
        status: inc.status,
        declaredBy: parseActorField(inc.command.dispatcher),
        commander: parseActorField(inc.command.commander),
      }));
    },
    listArtifacts: async (limit) => {
      const list = await artifacts.trpc.artifacts.list.query({
        limit: Math.min(limit, 500),
      });
      return list.map((art) => {
        const publisher =
          art.currentVersion === null
            ? null
            : parseActorField(art.currentVersion.publisher);
        return {
          id: art.id,
          title: art.title,
          boardSlug: art.boardSlug,
          ...(publisher === null
            ? {}
            : {
                publisherKey: publisher.key,
                publisherName: publisher.name,
                publisherKind: publisher.kind,
              }),
        };
      });
    },
  };
}

export async function runLiveBackfill(options: {
  readonly dryRun?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly agentsUrl?: string | undefined;
  readonly trackerUrl?: string | undefined;
}): Promise<BackfillReport> {
  const [sources, client] = await Promise.all([
    buildLiveBackfillSources({ trackerUrl: options.trackerUrl }),
    createAgentsClient({ baseUrl: options.agentsUrl }),
  ]);
  return runAgentsBackfill(sources, client, {
    dryRun: options.dryRun,
    limit: options.limit,
  });
}
