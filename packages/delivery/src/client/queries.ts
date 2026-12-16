import {
  queryOptions,
  type DefaultError,
  type QueryClient,
  type QueryExecuteOptions,
  type QueryKey,
} from "@tanstack/react-query";
import { z } from "zod";
import {
  OverviewSchema,
  PrincipalSchema,
  VersionSetRevisionSchema,
  WorkerPoolStateSchema,
  diffVersionSets,
} from "#shared/contract.ts";
import {
  ActivityPageSchema,
  BuildPageSchema,
  CommitListSchema,
  CommitStatusSchema,
  DeploymentPageSchema,
  EnvironmentPageDetailSchema,
  ExecutionPageSchema,
  ExecutionTraceSchema,
  HubGridSchema,
  HubOverviewSchema,
  ServicePipelineSchema,
  type ActivityQuery,
  type BuildListQuery,
  type DeploymentListQuery,
} from "#shared/hub/hub-contract.ts";
import {
  ArgoRuntimeIntegrationSchema,
  CiRunIntegrationSchema,
  SourceChangeIntegrationSchema,
} from "#shared/hub/integration-contract.ts";
import { MonitorStatusSchema } from "#shared/model/monitor-contract.ts";
import {
  ApprovalQueueItemSchema,
  DeploymentDetailV2Schema,
  EnvironmentSelectionSchema,
} from "#shared/model/route-contract.ts";
import { RollbackCandidatesSchema } from "#shared/model/selection-contract.ts";
import { RecoveryIntentV2Schema } from "#shared/recovery-intent.ts";
import { trpc, trpcClient } from "./trpc.ts";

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

/**
 * One tRPC read as TanStack Query options: tRPC's own key
 * (`trpc.<path>.queryKey(input)`), so the change feed invalidates by router
 * path, and the response checked against the schema the page reads it as.
 */
function read<T>(
  queryKey: QueryKey,
  schema: z.ZodType<T>,
  fetch: () => Promise<unknown>,
) {
  return queryOptions({
    queryKey,
    queryFn: async () => schema.parse(await fetch()),
  });
}

async function version(id: string) {
  return VersionSetRevisionSchema.parse(
    await trpcClient.versions.detail.query({ id }),
  );
}

/** What changed from one version set to another; `null` is a first release. */
async function versionDiff(fromId: string | null, toId: string) {
  const [from, to] = await Promise.all([
    fromId === null ? null : version(fromId),
    version(toId),
  ]);
  return diffVersionSets(from, to);
}

/** Every read the pages make, over tRPC. */
export const queries = {
  identity: () => ({
    ...read(trpc.identity.queryKey(), PrincipalSchema, () =>
      trpcClient.identity.query(),
    ),
    staleTime: Infinity,
  }),
  hub: () =>
    read(trpc.hub.overview.queryKey(), HubOverviewSchema, () =>
      trpcClient.hub.overview.query(),
    ),
  grid: () =>
    read(trpc.hub.grid.queryKey(), HubGridSchema, () =>
      trpcClient.hub.grid.query(),
    ),
  commits: (cursor: string | undefined) => {
    const input = cursor === undefined ? {} : { cursor };
    return read(trpc.commits.list.queryKey(input), CommitListSchema, () =>
      trpcClient.commits.list.query(input),
    );
  },
  commit: (sha: string) =>
    read(trpc.commits.detail.queryKey({ sha }), CommitStatusSchema, () =>
      trpcClient.commits.detail.query({ sha }),
    ),
  pipeline: (serviceId: string) =>
    read(
      trpc.service.pipeline.queryKey({ serviceId }),
      ServicePipelineSchema,
      () => trpcClient.service.pipeline.query({ serviceId }),
    ),
  executions: (serviceId: string, cursor: string | undefined) => {
    const input = cursor === undefined ? { serviceId } : { serviceId, cursor };
    return read(
      trpc.service.executions.queryKey(input),
      ExecutionPageSchema,
      () => trpcClient.service.executions.query(input),
    );
  },
  buildTrace: (buildId: string) =>
    read(trpc.trace.build.queryKey({ buildId }), ExecutionTraceSchema, () =>
      trpcClient.trace.build.query({ buildId }),
    ),
  versionTrace: (versionSetId: string) =>
    read(
      trpc.trace.version.queryKey({ versionSetId }),
      ExecutionTraceSchema,
      () => trpcClient.trace.version.query({ versionSetId }),
    ),
  ci: (buildId: string) =>
    queryOptions({
      ...read(
        trpc.integration.ci.queryKey({ buildId }),
        CiRunIntegrationSchema,
        () => trpcClient.integration.ci.query({ buildId }),
      ),
      refetchInterval: (query) =>
        query.state.data?.state === "available" &&
        ["running", "pending"].includes(query.state.data.data.status)
          ? RUNNING_CI_POLL_MS
          : false,
    }),
  source: (buildId: string) =>
    read(
      trpc.integration.source.queryKey({ buildId }),
      SourceChangeIntegrationSchema,
      () => trpcClient.integration.source.query({ buildId }),
    ),
  runtime: (environmentId: string) =>
    read(
      trpc.integration.runtime.queryKey({ environmentId }),
      ArgoRuntimeIntegrationSchema,
      () => trpcClient.integration.runtime.query({ environmentId }),
    ),
  deployment: (id: string) =>
    read(
      trpc.deployment.detail.queryKey({ id }),
      DeploymentDetailV2Schema,
      () => trpcClient.deployment.detail.query({ id }),
    ),
  deployments: (input: DeploymentListQuery) =>
    read(trpc.deployments.list.queryKey(input), DeploymentPageSchema, () =>
      trpcClient.deployments.list.query(input),
    ),
  approvals: () =>
    read(trpc.approvals.list.queryKey(), z.array(ApprovalQueueItemSchema), () =>
      trpcClient.approvals.list.query(),
    ),
  activity: (input: ActivityQuery) =>
    read(trpc.activity.list.queryKey(input), ActivityPageSchema, () =>
      trpcClient.activity.list.query(input),
    ),
  builds: (input: BuildListQuery) =>
    read(trpc.builds.list.queryKey(input), BuildPageSchema, () =>
      trpcClient.builds.list.query(input),
    ),
  environment: (id: string) =>
    read(
      trpc.environment.detail.queryKey({ id }),
      EnvironmentPageDetailSchema,
      () => trpcClient.environment.detail.query({ id }),
    ),
  selection: (id: string) =>
    read(
      trpc.environment.selection.queryKey({ id }),
      EnvironmentSelectionSchema,
      () => trpcClient.environment.selection.query({ id }),
    ),
  monitor: (id: string) =>
    read(trpc.environment.monitor.queryKey({ id }), MonitorStatusSchema, () =>
      trpcClient.environment.monitor.query({ id }),
    ),
  rollbackCandidates: (id: string) =>
    read(
      trpc.environment.rollbackCandidates.queryKey({ id }),
      RollbackCandidatesSchema,
      () => trpcClient.environment.rollbackCandidates.query({ id }),
    ),
  /** Every read of one environment: its detail, selection, monitor and candidates. */
  environmentReads: (id: string): QueryKey => [
    ["environment"],
    { input: { id } },
  ],
  recoveryIntent: (id: string) =>
    read(
      trpc.recoveryIntent.detail.queryKey({ id }),
      RecoveryIntentV2Schema,
      () => trpcClient.recoveryIntent.detail.query({ id }),
    ),
  overview: () =>
    read(trpc.overview.queryKey(), OverviewSchema, () =>
      trpcClient.overview.query(),
    ),
  versions: (serviceId: string) =>
    read(
      trpc.versions.list.queryKey({ serviceId }),
      z.array(VersionSetRevisionSchema),
      () => trpcClient.versions.list.query({ serviceId }),
    ),
  workers: (environmentId: string) =>
    read(
      trpc.workers.list.queryKey({ environmentId }),
      WorkerPoolStateSchema,
      () => trpcClient.workers.list.query({ environmentId }),
    ),
  /** Two version sets compared in the browser, keyed by both ends. */
  diff: (from: string | null, to: string) =>
    queryOptions({
      queryKey: ["diff", from, to],
      queryFn: () => versionDiff(from, to),
    }),
};
