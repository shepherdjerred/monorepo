import type { Hono } from "hono";
import { activeEnvironmentIds } from "#infrastructure/delivery-selection.ts";
import { approvalQueue } from "#infrastructure/selection/views.ts";
import {
  ActivityQuerySchema,
  BuildListQuerySchema,
  CommitListQuerySchema,
  DeploymentListQuerySchema,
  ExecutionQuerySchema,
  type CommitListQuery,
} from "#shared/hub/hub-contract.ts";
import { HubSearchQuerySchema } from "#shared/hub/search-contract.ts";
import type { Principal } from "#shared/contract.ts";
import type { Database } from "#infrastructure/database.ts";
import { hubOverview } from "#infrastructure/hub/overview.ts";
import { hubGrid } from "#infrastructure/hub/grid.ts";
import { searchDelivery } from "#infrastructure/hub/search.ts";
import { servicePipeline } from "#infrastructure/hub/pipeline.ts";
import { commitPage, commitStatus } from "#infrastructure/hub/commits.ts";
import {
  buildTrace,
  serviceExecutions,
  versionTrace,
} from "#infrastructure/hub/executions.ts";
import {
  buildPage,
  deploymentPage,
  environmentDetail,
} from "#infrastructure/hub/lists.ts";
import { activityPage } from "#infrastructure/hub/activity.ts";
import type { Enrichment } from "#infrastructure/enrichment/enrichment.ts";

type AppEnv = { Variables: { principal: Principal; requestId: string } };

/** Coalesces concurrent identical reads triggered by SSE invalidation bursts. */
function coalesceInFlight<T>(load: () => Promise<T>): () => Promise<T> {
  let inflight: Promise<T> | undefined;
  return () => {
    inflight ??= (async () => {
      try {
        return await load();
      } finally {
        inflight = undefined;
      }
    })();
    return inflight;
  };
}

/**
 * The hub's busiest reads, each coalesced while in flight. REST and tRPC
 * share one set, so a burst across both still reads the database once.
 */
export function createHubReaders(database: Database) {
  const readNewestCommits = coalesceInFlight(() => commitPage(database, {}));
  return {
    overview: coalesceInFlight(() => hubOverview(database)),
    grid: coalesceInFlight(() => hubGrid(database)),
    commits: (query: CommitListQuery) =>
      query.cursor === undefined
        ? readNewestCommits()
        : commitPage(database, query),
  };
}
export type HubReaders = ReturnType<typeof createHubReaders>;

/** Browser hub reads. Registered before the parameterized legacy routes. */
export function registerHubRoutes<E extends AppEnv>(
  app: Hono<E>,
  database: Database,
  readers: HubReaders,
) {
  app.get("/api/v1/hub", async (c) => c.json(await readers.overview()));
  app.get("/api/v1/hub/grid", async (c) => c.json(await readers.grid()));
  app.get("/api/v1/commits", async (c) =>
    c.json(await readers.commits(CommitListQuerySchema.parse(c.req.query()))),
  );
  app.get("/api/v1/commits/:sha", async (c) =>
    c.json(await commitStatus(database, c.req.param("sha"))),
  );
  app.get("/api/v1/services/:id/pipeline", async (c) =>
    c.json(
      await servicePipeline(
        database,
        c.req.param("id"),
        await activeEnvironmentIds(database),
      ),
    ),
  );
  app.get("/api/v1/services/:id/executions", async (c) =>
    c.json(
      await serviceExecutions(
        database,
        c.req.param("id"),
        ExecutionQuerySchema.parse(c.req.query()).cursor,
      ),
    ),
  );
  app.get("/api/v1/builds", async (c) =>
    c.json(
      await buildPage(database, BuildListQuerySchema.parse(c.req.query())),
    ),
  );
  app.get("/api/v1/builds/:id", async (c) =>
    c.json(await buildTrace(database, c.req.param("id"))),
  );
  app.get("/api/v1/versions/:id/trace", async (c) =>
    c.json(await versionTrace(database, c.req.param("id"))),
  );
  app.get("/api/v1/deployments", async (c) =>
    c.json(
      await deploymentPage(
        database,
        DeploymentListQuerySchema.parse(c.req.query()),
      ),
    ),
  );
  app.get("/api/v1/approvals", async (c) =>
    c.json(await approvalQueue(database)),
  );
  // Not `/api/v1/activity`: EasyPrivacy blocks same-origin XHR matching `/api/v1/activity|`.
  app.get("/api/v1/audit", async (c) =>
    c.json(
      await activityPage(database, ActivityQuerySchema.parse(c.req.query())),
    ),
  );
  app.get("/api/v1/environments/:id", async (c) =>
    c.json(await environmentDetail(database, c.req.param("id"))),
  );
  app.get("/api/v1/search", async (c) => {
    const query = HubSearchQuerySchema.parse(c.req.query());
    return c.json(await searchDelivery(database, query.q, query.limit));
  });
}

export function registerIntegrationRoutes<E extends AppEnv>(
  app: Hono<E>,
  enrichment: Enrichment,
) {
  app.get("/api/v1/builds/:id/ci", async (c) =>
    c.json(await enrichment.ci(c.req.param("id"))),
  );
  app.get("/api/v1/builds/:id/source", async (c) =>
    c.json(await enrichment.source(c.req.param("id"))),
  );
  app.get("/api/v1/environments/:id/runtime", async (c) =>
    c.json(await enrichment.runtime(c.req.param("id"))),
  );
}
