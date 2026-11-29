import {
  queryOptions,
  type DefaultError,
  type QueryClient,
  type QueryExecuteOptions,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  ActivityQuery,
  BuildListQuery,
  DeploymentListQuery,
} from "#shared/hub/hub-contract.ts";
import { delivery, hub } from "./api.ts";
import { GRID_KEY } from "./change-keys.ts";

/** A running CI pipeline is not a Delivery change, so it is polled. */
const RUNNING_CI_POLL_MS = 10_000;

/** Warm the cache without blocking a route transition. */
export async function prefetchRouteQuery<T, Key extends QueryKey>(
  client: QueryClient,
  options: QueryExecuteOptions<T, DefaultError, T, T, Key>,
): Promise<void> {
  try {
    await client.query(options);
  } catch {
    // Query stores the failure for the page's LoadingBlock.
  }
}

export const queries = {
  identity: () =>
    queryOptions({
      queryKey: ["identity"],
      queryFn: () => delivery.identity(),
      staleTime: Infinity,
    }),
  hub: () => queryOptions({ queryKey: ["hub"], queryFn: () => hub.hub() }),
  grid: () => queryOptions({ queryKey: GRID_KEY, queryFn: () => hub.grid() }),
  // An object key cannot collide with a commit's `["commits", sha]`.
  commits: (cursor: string | undefined) =>
    queryOptions({
      queryKey: ["commits", { cursor: cursor ?? null }],
      queryFn: () => hub.commits(cursor),
    }),
  commit: (sha: string) =>
    queryOptions({
      queryKey: ["commits", sha],
      queryFn: () => hub.commit(sha),
    }),
  pipeline: (serviceId: string) =>
    queryOptions({
      queryKey: ["service", serviceId, "pipeline"],
      queryFn: () => hub.pipeline(serviceId),
    }),
  executions: (serviceId: string, cursor: string | undefined) =>
    queryOptions({
      queryKey: ["service", serviceId, "executions", cursor ?? null],
      queryFn: () => hub.executions(serviceId, cursor),
    }),
  buildTrace: (buildId: string) =>
    queryOptions({
      queryKey: ["trace", "build", buildId],
      queryFn: () => hub.buildTrace(buildId),
    }),
  versionTrace: (versionSetId: string) =>
    queryOptions({
      queryKey: ["trace", "version", versionSetId],
      queryFn: () => hub.versionTrace(versionSetId),
    }),
  ci: (buildId: string) =>
    queryOptions({
      queryKey: ["integration", "ci", buildId],
      queryFn: () => hub.ci(buildId),
      refetchInterval: (query) =>
        query.state.data?.state === "available" &&
        ["running", "pending"].includes(query.state.data.data.status)
          ? RUNNING_CI_POLL_MS
          : false,
    }),
  source: (buildId: string) =>
    queryOptions({
      queryKey: ["integration", "source", buildId],
      queryFn: () => hub.source(buildId),
    }),
  runtime: (environmentId: string) =>
    queryOptions({
      queryKey: ["integration", "runtime", environmentId],
      queryFn: () => hub.runtime(environmentId),
    }),
  deployment: (deploymentId: string) =>
    queryOptions({
      queryKey: ["deployment", deploymentId],
      queryFn: () => delivery.deployment(deploymentId),
    }),
  deployments: (input: DeploymentListQuery) =>
    queryOptions({
      queryKey: ["deployments", input],
      queryFn: () => hub.deployments(input),
    }),
  approvals: () =>
    queryOptions({ queryKey: ["approvals"], queryFn: () => hub.approvals() }),
  activity: (input: ActivityQuery) =>
    queryOptions({
      queryKey: ["activity", input],
      queryFn: () => hub.activity(input),
    }),
  builds: (input: BuildListQuery) =>
    queryOptions({
      queryKey: ["builds", input],
      queryFn: () => hub.builds(input),
    }),
  environment: (environmentId: string) =>
    queryOptions({
      queryKey: ["environment", environmentId],
      queryFn: () => hub.environment(environmentId),
    }),
  selection: (environmentId: string) =>
    queryOptions({
      queryKey: ["environment", environmentId, "selection"],
      queryFn: () => delivery.selection(environmentId),
    }),
  monitor: (environmentId: string) =>
    queryOptions({
      queryKey: ["environment", environmentId, "monitor"],
      queryFn: () => delivery.monitor(environmentId),
    }),
  rollbackCandidates: (environmentId: string) =>
    queryOptions({
      queryKey: ["environment", environmentId, "rollback-candidates"],
      queryFn: () => delivery.rollbackCandidates(environmentId),
    }),
  recoveryIntent: (intentId: string) =>
    queryOptions({
      queryKey: ["recovery-intent", intentId],
      queryFn: () => delivery.recoveryIntent(intentId),
    }),
  overview: () =>
    queryOptions({
      queryKey: ["overview"],
      queryFn: () => delivery.overview(),
    }),
  versions: (serviceId: string) =>
    queryOptions({
      queryKey: ["versions", serviceId],
      queryFn: () => delivery.versions(serviceId),
    }),
};
