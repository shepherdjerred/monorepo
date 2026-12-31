import {
  AgentHarnessSchema,
  AgentKeySchema,
  AgentInitiatorSchema,
  AgentStatusSchema,
  DispatchStatusResponseSchema,
  type AgentLinkKind,
  type AgentPlanContentInput,
  type AgentTranscriptInput,
  type DiscoverAgentsInput,
  type DispatchStatusResponse,
  type ListAgentsInput,
  type OrphanKind,
} from "@shepherdjerred/agents/contract";
import type { AppRouter } from "@shepherdjerred/agents/router";
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { MergeActivitySchema } from "@shepherdjerred/ops-model/merge-activity.ts";
import {
  MergeIdSchema,
  MergeListSchema,
  MergePositiveIntSchema,
  type MergeList,
} from "@shepherdjerred/ops-model/merge.ts";
import { queryOptions } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { z } from "zod";

import {
  opsFacetResponseSchema,
  type OpsFacetResponse,
} from "#shared/ops-schema";

const GITHUB_FACET_SCHEMA = opsFacetResponseSchema("github");
const HUB_READ_REQUEST = { cache: "no-store", redirect: "error" } as const;

export const AGENTS_TRPC_URL = "/api/agents/trpc";

export const agentsTrpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [httpBatchLink({ url: AGENTS_TRPC_URL })],
});

const ScopeSchema = z.enum(["live", "all"]);
const GroupBySchema = z.enum(["machine", "none"]);
const FlagSchema = z.enum(["0", "1"]);

export const HUB_AGENT_DETAIL_TABS = [
  "overview",
  "transcript",
  "plans",
  "worktrees",
  "links",
  "timeline",
  "graph",
] as const;

export type HubAgentDetailTab = (typeof HUB_AGENT_DETAIL_TABS)[number];

const HubAgentDetailTabSchema = z.enum(HUB_AGENT_DETAIL_TABS);

export const agentsFleetSearch = zodSearch({
  machine: searchText,
  harness: searchText.pipe(AgentHarnessSchema),
  status: searchText.pipe(AgentStatusSchema),
  initiator: searchText.pipe(AgentInitiatorSchema),
  q: searchText,
  scope: searchText.pipe(ScopeSchema),
  groupBy: searchText.pipe(GroupBySchema),
});

export type AgentsFleetSearch = ReturnType<typeof agentsFleetSearch>;

export const agentsGraphSearch = zodSearch({
  mode: searchText.pipe(z.enum(["fleet", "focus", "machines"])),
  agent: searchText.pipe(AgentKeySchema),
  pr: searchText
    .pipe(z.string().regex(/^[1-9]\d*$/u))
    .transform(Number)
    .pipe(MergePositiveIntSchema),
  batch: searchText.pipe(MergeIdSchema),
  view: searchText.pipe(z.enum(["map", "timeline"])),
});
export type AgentsGraphSearch = ReturnType<typeof agentsGraphSearch>;

export const agentsArchiveSearch = zodSearch({
  q: searchText,
  transcripts: searchText.pipe(FlagSchema),
  historical: searchText.pipe(FlagSchema),
});

export type AgentsArchiveSearch = ReturnType<typeof agentsArchiveSearch>;

export const agentDetailSearch = zodSearch({
  tab: searchText.pipe(HubAgentDetailTabSchema),
  planId: searchText,
});

export type AgentDetailSearch = ReturnType<typeof agentDetailSearch>;

export function agentsListQuery(input: ListAgentsInput) {
  return queryOptions({
    queryKey: ["hub-agents", "list", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.list.query(input, { signal }),
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
}

export function agentsDiscoverQuery(
  input: DiscoverAgentsInput,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["hub-agents", "discover", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.discover.query(input, { signal }),
    enabled,
    staleTime: 15_000,
  });
}

export function agentByKeyQuery(key: string) {
  return queryOptions({
    queryKey: ["hub-agents", "byKey", key] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.byKey.query({ key }, { signal }),
    staleTime: 15_000,
  });
}

export function agentOwnershipQuery(key: string) {
  return queryOptions({
    queryKey: ["hub-agents", "ownership", key] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.ownership.query({ key }, { signal }),
    staleTime: 15_000,
  });
}

export function agentsOrphansQuery(kind: OrphanKind) {
  const input = { kind, limit: 50 } as const;
  return queryOptions({
    queryKey: ["hub-agents", "orphans", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.orphans.query(input, { signal }),
    staleTime: 15_000,
  });
}

export function agentTranscriptQuery(
  input: AgentTranscriptInput,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["hub-agents", "transcript", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.transcript.query(input, { signal }),
    enabled,
    staleTime: 30_000,
  });
}

export function agentPlanContentQuery(
  input: AgentPlanContentInput,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: ["hub-agents", "planContent", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.agents.planContent.query(input, { signal }),
    enabled,
    staleTime: 60_000,
  });
}

export function agentsLinksByKindQuery(kind: AgentLinkKind) {
  const input = { kind, limit: 500 } as const;
  return queryOptions({
    queryKey: ["hub-agents", "linksByKind", input] as const,
    queryFn: ({ signal }) =>
      agentsTrpcClient.links.byKind.query(input, { signal }),
    staleTime: 15_000,
  });
}

function isGracefullyUnavailable(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}

async function fetchHubGithubFacet(
  signal: AbortSignal,
): Promise<OpsFacetResponse<"github"> | null> {
  const response = await fetch("/api/v1/ops/facets/github", {
    ...HUB_READ_REQUEST,
    signal,
  });
  if (isGracefullyUnavailable(response.status)) return null;
  if (!response.ok) {
    throw new Error("Hub could not load GitHub pull requests.");
  }
  return GITHUB_FACET_SCHEMA.parse(await response.json());
}

export function hubGithubFacetQuery() {
  return queryOptions({
    queryKey: ["hub-agents", "githubFacet"] as const,
    queryFn: ({ signal }) => fetchHubGithubFacet(signal),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

async function fetchHubMergeBatches(
  signal: AbortSignal,
): Promise<MergeList | null> {
  const response = await fetch("/api/merge/v1", {
    ...HUB_READ_REQUEST,
    signal,
  });
  if (isGracefullyUnavailable(response.status)) return null;
  if (!response.ok) {
    throw new Error("Hub could not load Merge Queue batches.");
  }
  return MergeListSchema.parse(await response.json());
}

export function hubMergeBatchesQuery() {
  return queryOptions({
    queryKey: ["hub-agents", "mergeBatches"] as const,
    queryFn: ({ signal }) => fetchHubMergeBatches(signal),
    retry: false,
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}

export function graphActivityQuery() {
  return queryOptions({
    queryKey: ["hub-agents", "mergeActivity"] as const,
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/merge/v1/activity", {
        ...HUB_READ_REQUEST,
        signal,
      });
      if (isGracefullyUnavailable(response.status)) return null;
      if (!response.ok) throw new Error("Hub could not load merge activity.");
      return MergeActivitySchema.parse(await response.json());
    },
    retry: false,
    staleTime: 10_000,
    refetchInterval: 15_000,
  });
}

const TrpcDataEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

async function fetchDispatchStatus(
  signal: AbortSignal | undefined,
): Promise<DispatchStatusResponse> {
  const response = await fetch(`${AGENTS_TRPC_URL}/dispatch.status`, {
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) {
    throw new Error(
      `dispatch.status failed with HTTP ${String(response.status)}`,
    );
  }
  const envelope = TrpcDataEnvelopeSchema.parse(await response.json());
  return DispatchStatusResponseSchema.parse(envelope.result.data);
}

export function dispatchStatusQuery() {
  return queryOptions({
    queryKey: ["hub-agents", "dispatch-status"] as const,
    queryFn: ({ signal }) => fetchDispatchStatus(signal),
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: false,
  });
}
