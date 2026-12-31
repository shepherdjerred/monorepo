import {
  createConsoleRegistry,
  createConsoleServer,
  IdentityRejectedError,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { ArtifactsError, STATUS } from "#application/errors.ts";
import type { Caller } from "#application/types.ts";
import {
  createContentCatalog,
  type ContentCatalog,
} from "#application/content-catalog.ts";
import type { BacklinkOptions } from "#application/mentions.ts";
import { createServices, type Services } from "#application/services.ts";
import { createTokenCache } from "#application/token-cache.ts";
import type { ArtifactsAgentsReporter } from "#infrastructure/agents-registry.ts";
import type { ChangeHub } from "#infrastructure/change-hub.ts";
import type { Settings } from "#infrastructure/config.ts";
import type { Database } from "#infrastructure/database.ts";
import { reportError } from "#infrastructure/log.ts";
import { createMetrics } from "#infrastructure/metrics.ts";
import {
  meterObjectStore,
  type ObjectStore,
} from "#infrastructure/object-store.ts";
import { appHostOptions } from "./app-host.ts";
import { databaseReady } from "./health.ts";
import {
  buildBridge,
  createViewerAssets,
  type BridgeAssets,
  type ViewerAssets,
} from "./assets.ts";
import { createContentHandler } from "./content-host.ts";
import { hostOf, routeByHost } from "./host-router.ts";
import { createInternalHandler } from "./internal-host.ts";
import type { StreamStats } from "./streams.ts";

export type RuntimeInput = {
  db: Database;
  store: ObjectStore;
  settings: Settings;
  hub: ChangeHub;
  appOrigin: string;
  contentOrigin: string;
  /** Iris's limited token (`assistant-access.ts`). */
  assistantToken?: string | undefined;
  /** Where `start()` listens; tests never listen. */
  listen?: { hostname: string; port: number };
  /** The largest request body read; uploads stream up to the file ceiling. */
  maxRequestBodySize?: number;
  clientRoot?: string;
  heartbeatMs?: number;
  /** Replaces the database-backed catalog, for tests of the content host. */
  catalog?: ContentCatalog;
  bridge?: BridgeAssets;
  viewer?: ViewerAssets;
  now?: () => Date;
  agents?: ArtifactsAgentsReporter | undefined;
  backlinks?: BacklinkOptions | undefined;
};

export type Runtime = {
  /** The one listener: the app host on the console kit, the others beside it. */
  server: ConsoleServer<{ caller: Caller }>;
  fetch: (request: Request) => Promise<Response>;
  services: Services;
  stats: StreamStats;
};

/** Wires the use cases and the three host classes onto one console server. */
export async function createRuntime(input: RuntimeInput): Promise<Runtime> {
  const metrics = createMetrics();
  const registry = createConsoleRegistry("artifacts");
  const store = meterObjectStore(input.store, metrics);
  const tokens = createTokenCache();
  const services = createServices(
    {
      db: input.db,
      store,
      settings: input.settings,
      origins: { app: input.appOrigin, content: input.contentOrigin },
      metrics,
      tokens,
      now: input.now ?? (() => new Date()),
      ...(input.agents === undefined ? {} : { agents: input.agents }),
    },
    input.backlinks,
  );
  const stats: StreamStats = { feedback: 0, events: 0 };
  const operatorLogins = () => input.settings.value("operatorLogins");
  const bridge = input.bridge ?? (await buildBridge(input.appOrigin));
  const content = createContentHandler({
    catalog: input.catalog ?? createContentCatalog(input.db),
    store,
    tokens,
    origins: { appOrigin: input.appOrigin, contentOrigin: input.contentOrigin },
    bridge,
    viewer: input.viewer ?? createViewerAssets(),
    metrics,
    operatorLogins,
    ready: databaseReady(input.db),
  });
  const internal = createInternalHandler({
    services,
    hub: input.hub,
    stats,
    metrics,
    registry,
  });
  // The content host serves untrusted bytes under its own sandbox headers and
  // the internal host is the in-cluster surface, so both answer alone; the
  // app host is the console app.
  const otherHost = routeByHost({
    appHost: hostOf(input.appOrigin),
    contentHost: hostOf(input.contentOrigin),
    content,
    internal,
  });
  const server = createConsoleServer({
    name: "artifacts",
    hostname: input.listen?.hostname ?? "127.0.0.1",
    port: input.listen?.port ?? 0,
    ...(input.maxRequestBodySize === undefined
      ? {}
      : { maxRequestBodySize: input.maxRequestBodySize }),
    metrics: { registry },
    otherHosts: otherHost,
    ...appHostOptions({
      services,
      store,
      hub: input.hub,
      stats,
      metrics,
      origins: { app: input.appOrigin, content: input.contentOrigin },
      operatorLogins,
      assistantToken: input.assistantToken,
      ...(input.clientRoot === undefined
        ? {}
        : { clientRoot: input.clientRoot }),
      ...(input.heartbeatMs === undefined
        ? {}
        : { heartbeatMs: input.heartbeatMs }),
    }),
    onError: (error) => {
      reportError(error);
    },
  });
  server.app.onError((error, c) => {
    if (error instanceof ArtifactsError) {
      return c.json(
        { error: error.message, ...error.data },
        STATUS[error.code],
      );
    }
    if (error instanceof IdentityRejectedError)
      return c.json({ error: error.message }, error.status);
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof z.ZodError) {
      return c.json(
        { error: "Invalid request", details: z.treeifyError(error) },
        400,
      );
    }
    reportError(error);
    return c.json({ error: "Internal server error" }, 500);
  });
  return {
    server,
    fetch: async (request) => server.fetch(request),
    services,
    stats,
  };
}
