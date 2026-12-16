import {
  AgentHarnessSchema,
  AgentStatusSchema,
  type AgentPlanContentInput,
  type AgentTranscriptInput,
  type DiscoverAgentsInput,
  type ListAgentsInput,
  type OrphanKind,
} from "@shepherdjerred/agents/contract";
import type { AppRouter } from "@shepherdjerred/agents/router";
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { queryOptions } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { z } from "zod";

export const AGENTS_TRPC_URL = "/api/agents/trpc";

export const agentsTrpcClient = createTRPCClient<AppRouter>({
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
  q: searchText,
  scope: searchText.pipe(ScopeSchema),
  groupBy: searchText.pipe(GroupBySchema),
});

export type AgentsFleetSearch = ReturnType<typeof agentsFleetSearch>;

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
