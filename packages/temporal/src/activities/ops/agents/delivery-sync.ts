import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  AgentKeySchema,
  type AgentKey,
} from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import {
  fetchAgentsMutation,
  fetchAgentsQuery,
  fetchDeliveryJson,
  type FetchLike,
  type HttpTarget,
} from "./delivery-sync-http.ts";

const SOURCE = "temporal";
const DEFAULT_MAX_BUILDS = 50;
const AGENT_KEY_TRAILER_PATTERN = /^[ \t]*Agent-Key:[ \t]*(\S+)[ \t]*$/gimu;
const GITHUB_PR_URL_PATTERN =
  /^https?:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/iu;

const BuildItemSchema = z.object({
  id: z.string().min(1),
  serviceId: z.string().min(1),
  sourceRevision: z.string().min(7),
  ciUrl: z.string().nullable().optional(),
  status: z.string().min(1),
});
type BuildItem = z.infer<typeof BuildItemSchema>;

const BuildPageSchema = z.object({
  items: z.array(BuildItemSchema),
  nextCursor: z.string().nullable().optional(),
});

const TraceDeploymentSchema = z.object({
  id: z.string().min(1),
  environmentId: z.string().min(1),
  serviceId: z.string().min(1).optional(),
  status: z.string().min(1),
});

const ExecutionTraceSchema = z.object({
  build: BuildItemSchema.nullable().optional(),
  deployments: z.array(TraceDeploymentSchema).default([]),
});

const SourceChangeDataSchema = z.object({
  sha: z.string().min(7),
  headline: z.string().default(""),
  body: z.string().default(""),
  url: z.string().optional(),
  pullRequest: z
    .object({
      number: z.number().int().positive(),
      title: z.string().optional(),
      url: z.string().optional(),
    })
    .nullable()
    .optional(),
});
type SourceChangeData = z.infer<typeof SourceChangeDataSchema>;

const SourceChangeIntegrationSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("available"), data: SourceChangeDataSchema }),
  z.object({ state: z.literal("unavailable") }),
]);

const LinkMatchSchema = z.object({
  id: z.string().min(1),
  kind: z.string(),
  refId: z.string(),
  agent: z.object({ key: AgentKeySchema }),
});

const LinksByRefResponseSchema = z.object({
  links: z.array(LinkMatchSchema),
  derivedLinks: z.array(LinkMatchSchema).optional(),
});

const SweepStaleResponseSchema = z.object({
  sweptCount: z.number().int().nonnegative(),
  sweptKeys: z.array(AgentKeySchema),
});

export type ReconcileAgentDeliveryOptions = {
  readonly deliveryApiUrl: string;
  readonly deliveryToken: string;
  readonly agentsApiUrl: string;
  readonly agentsToken: string;
  readonly fetch?: FetchLike | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly maxBuilds?: number | undefined;
};

export type AgentDeliverySyncResult = {
  readonly buildsScanned: number;
  readonly deploymentsMatched: number;
  readonly linksUpserted: number;
  readonly sweptCount: number;
  readonly sweptKeys: readonly AgentKey[];
};

type AgentAttribution = {
  readonly agentKey: AgentKey;
  readonly viaLinkId?: string | undefined;
};

type DeliveryLinkPayload = {
  readonly kind: "delivery";
  readonly ref: string;
  readonly role: "transitive_creator";
  readonly title: string;
  readonly url?: string | undefined;
  readonly status: string;
  readonly source: typeof SOURCE;
  readonly viaLinkId?: string | undefined;
  readonly metadata: {
    readonly buildId: string;
    readonly deploymentId: string | null;
    readonly environmentId: string | null;
    readonly status: string;
    readonly sourceRevision: string;
    readonly prNumber: number | null;
  };
};

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Extracts all valid `Agent-Key: <key>` git commit trailers, deduplicated. */
export function extractAgentKeysFromText(text: string): AgentKey[] {
  const keys: AgentKey[] = [];
  const seen = new Set<string>();
  const regex = new RegExp(AGENT_KEY_TRAILER_PATTERN.source, "gimu");
  for (const match of text.matchAll(regex)) {
    const candidate = match[1]?.trim();
    if (candidate === undefined) continue;
    const parsed = AgentKeySchema.safeParse(candidate);
    if (parsed.success && !seen.has(parsed.data)) {
      seen.add(parsed.data);
      keys.push(parsed.data);
    }
  }
  return keys;
}

/** Extracts the first valid `Agent-Key: <key>` git commit trailer, or `null`. */
export function extractAgentKeyFromText(text: string): AgentKey | null {
  return extractAgentKeysFromText(text)[0] ?? null;
}

/** Candidate `refId` strings for matching PR links in `packages/agents`. */
export function prRefCandidates(
  prNumber: number,
  prUrl?: string | null,
): string[] {
  const candidates: string[] = [];
  const match =
    prUrl === undefined || prUrl === null
      ? null
      : GITHUB_PR_URL_PATTERN.exec(prUrl.trim());
  if (match?.[1] !== undefined) {
    candidates.push(`${match[1]}#${String(prNumber)}`);
  }
  candidates.push(`#${String(prNumber)}`, String(prNumber));
  return [...new Set(candidates)];
}

async function resolveBuildAttributions(
  agentsTarget: HttpTarget,
  sourceRevision: string,
  sourceChange: SourceChangeData | null,
): Promise<AgentAttribution[]> {
  const byAgent = new Map<AgentKey, AgentAttribution>();

  const recordMatch = (agentKey: AgentKey, viaLinkId?: string): void => {
    const existing = byAgent.get(agentKey);
    if (
      existing === undefined ||
      (viaLinkId !== undefined && existing.viaLinkId === undefined)
    ) {
      byAgent.set(agentKey, {
        agentKey,
        ...(viaLinkId === undefined ? {} : { viaLinkId }),
      });
    }
  };

  const pr = sourceChange?.pullRequest ?? null;
  if (pr !== null) {
    for (const refId of prRefCandidates(pr.number, pr.url)) {
      const result = await fetchAgentsQuery(
        agentsTarget,
        "links.byRef",
        { kind: "pr", refId, includeDerived: false },
        LinksByRefResponseSchema,
      );
      for (const link of result.links) {
        recordMatch(link.agent.key, link.id);
      }
    }
  }

  const commitMatches = await fetchAgentsQuery(
    agentsTarget,
    "links.byRef",
    { kind: "commit", refId: sourceRevision, includeDerived: false },
    LinksByRefResponseSchema,
  );
  for (const link of commitMatches.links) {
    recordMatch(link.agent.key, link.id);
  }

  if (sourceChange !== null) {
    const commitText = `${sourceChange.headline}\n${sourceChange.body}`;
    for (const trailerKey of extractAgentKeysFromText(commitText)) {
      recordMatch(trailerKey);
    }
  }

  return [...byAgent.values()];
}

function buildDeliveryLinks(
  build: BuildItem,
  deployments: readonly z.infer<typeof TraceDeploymentSchema>[],
  prNumber: number | null,
  viaLinkId: string | undefined,
): DeliveryLinkPayload[] {
  const optionalUrl =
    build.ciUrl === undefined || build.ciUrl === null
      ? {}
      : { url: build.ciUrl };
  const optionalVia = viaLinkId === undefined ? {} : { viaLinkId };

  if (deployments.length === 0) {
    return [
      {
        kind: "delivery",
        ref: build.id,
        role: "transitive_creator",
        title: `${build.serviceId} build`,
        ...optionalUrl,
        status: build.status,
        source: SOURCE,
        ...optionalVia,
        metadata: {
          buildId: build.id,
          deploymentId: null,
          environmentId: null,
          status: build.status,
          sourceRevision: build.sourceRevision,
          prNumber,
        },
      },
    ];
  }

  return deployments.map((deployment) => ({
    kind: "delivery",
    ref: deployment.id,
    role: "transitive_creator",
    title: `${build.serviceId} (${deployment.environmentId})`,
    ...optionalUrl,
    status: deployment.status,
    source: SOURCE,
    ...optionalVia,
    metadata: {
      buildId: build.id,
      deploymentId: deployment.id,
      environmentId: deployment.environmentId,
      status: deployment.status,
      sourceRevision: build.sourceRevision,
      prNumber,
    },
  }));
}

async function loadSourceChange(
  deliveryTarget: HttpTarget,
  cache: Map<string, SourceChangeData | null>,
  build: BuildItem,
): Promise<SourceChangeData | null> {
  const cached = cache.get(build.sourceRevision);
  if (cached !== undefined) return cached;
  let resolved: SourceChangeData | null;
  try {
    const integration = await fetchDeliveryJson(
      deliveryTarget,
      `builds/${encodeURIComponent(build.id)}/source`,
      SourceChangeIntegrationSchema,
    );
    resolved = integration.state === "available" ? integration.data : null;
  } catch {
    resolved = null;
  }
  cache.set(build.sourceRevision, resolved);
  return resolved;
}

async function flushDeliveryLinks(
  agentsTarget: HttpTarget,
  linksByAgent: ReadonlyMap<AgentKey, DeliveryLinkPayload[]>,
): Promise<number> {
  let linksUpserted = 0;
  for (const [agentKey, links] of linksByAgent) {
    for (let offset = 0; offset < links.length; offset += 200) {
      const batch = links.slice(offset, offset + 200);
      await fetchAgentsMutation(
        agentsTarget,
        "agents.upsertLinks",
        { agentKey, links: batch, source: SOURCE },
        z.unknown(),
      );
      linksUpserted += batch.length;
    }
  }
  return linksUpserted;
}

/**
 * Reconciles recent Delivery builds, deployments, and source changes into
 * `packages/agents` transitive `delivery` links and invokes `ops.sweepStale`.
 */
export async function reconcileAgentDelivery(
  options: ReconcileAgentDeliveryOptions,
): Promise<AgentDeliverySyncResult> {
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const deliveryTarget: HttpTarget = {
    baseUrl: options.deliveryApiUrl,
    token: options.deliveryToken,
    fetch: doFetch,
    signal: options.signal,
  };
  const agentsTarget: HttpTarget = {
    baseUrl: options.agentsApiUrl,
    token: options.agentsToken,
    fetch: doFetch,
    signal: options.signal,
  };

  const buildsPage = await fetchDeliveryJson(
    deliveryTarget,
    "builds",
    BuildPageSchema,
  );
  const builds = buildsPage.items.slice(
    0,
    options.maxBuilds ?? DEFAULT_MAX_BUILDS,
  );
  const sourceCache = new Map<string, SourceChangeData | null>();
  const attributionCache = new Map<string, AgentAttribution[]>();
  const linksByAgent = new Map<AgentKey, DeliveryLinkPayload[]>();
  let deploymentsMatched = 0;

  for (const build of builds) {
    const sourceChange = await loadSourceChange(
      deliveryTarget,
      sourceCache,
      build,
    );
    let attributions = attributionCache.get(build.sourceRevision);
    if (attributions === undefined) {
      attributions = await resolveBuildAttributions(
        agentsTarget,
        build.sourceRevision,
        sourceChange,
      );
      attributionCache.set(build.sourceRevision, attributions);
    }
    if (attributions.length === 0) continue;

    const trace = await fetchDeliveryJson(
      deliveryTarget,
      `builds/${encodeURIComponent(build.id)}`,
      ExecutionTraceSchema,
    );
    deploymentsMatched += trace.deployments.length;
    const prNumber = sourceChange?.pullRequest?.number ?? null;
    for (const attribution of attributions) {
      const pending = linksByAgent.get(attribution.agentKey) ?? [];
      pending.push(
        ...buildDeliveryLinks(
          build,
          trace.deployments,
          prNumber,
          attribution.viaLinkId,
        ),
      );
      linksByAgent.set(attribution.agentKey, pending);
    }
  }

  const linksUpserted = await flushDeliveryLinks(agentsTarget, linksByAgent);
  const sweep = await fetchAgentsMutation(
    agentsTarget,
    "ops.sweepStale",
    {},
    SweepStaleResponseSchema,
  );

  return {
    buildsScanned: builds.length,
    deploymentsMatched,
    linksUpserted,
    sweptCount: sweep.sweptCount,
    sweptKeys: sweep.sweptKeys,
  };
}

export async function syncAgentDelivery(): Promise<AgentDeliverySyncResult> {
  const deliveryApiUrl = nonEmpty(Bun.env["DELIVERY_API_URL"]);
  const deliveryToken =
    nonEmpty(Bun.env["DELIVERY_READ_TOKEN"]) ??
    nonEmpty(Bun.env["DELIVERY_EXECUTOR_TOKEN"]);
  const agentsApiUrl = nonEmpty(Bun.env["AGENTS_API_URL"]);
  const agentsToken = nonEmpty(Bun.env["AGENTS_SCHEDULER_TOKEN"]);

  if (deliveryApiUrl === undefined || deliveryToken === undefined) {
    throw ApplicationFailure.nonRetryable(
      "Delivery bootstrap is missing (DELIVERY_API_URL / DELIVERY_READ_TOKEN)",
      "DeliveryBootstrapMissing",
    );
  }
  if (agentsApiUrl === undefined || agentsToken === undefined) {
    throw ApplicationFailure.nonRetryable(
      "Agents bootstrap is missing (AGENTS_API_URL / AGENTS_SCHEDULER_TOKEN)",
      "AgentsBootstrapMissing",
    );
  }

  return reconcileAgentDelivery({
    deliveryApiUrl,
    deliveryToken,
    agentsApiUrl,
    agentsToken,
    signal: Context.current().cancellationSignal,
  });
}

export const agentDeliverySyncActivities = {
  syncAgentDelivery,
};
