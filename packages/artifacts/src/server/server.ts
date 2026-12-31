import type { Server } from "bun";
import type { ConsoleServer } from "@shepherdjerred/console-server";
import type { Caller } from "#application/types.ts";
import { createArtifactsAgentsReporter } from "#infrastructure/agents-registry.ts";
import type { ChangeHub } from "#infrastructure/change-hub.ts";
import type { Bootstrap } from "#infrastructure/bootstrap.ts";
import type { Settings } from "#infrastructure/config.ts";
import type { Database } from "#infrastructure/database.ts";
import type { ObjectStore } from "#infrastructure/object-store.ts";
import { buildBridge, createViewerAssets } from "./assets.ts";
import { createRuntime } from "./runtime.ts";

/**
 * Starts the one listener through the console server kit. Signals are the
 * caller's: open streams must end before the listener drains.
 */
export async function startServer(options: {
  config: Bootstrap;
  db: Database;
  store: ObjectStore;
  settings: Settings;
  hub: ChangeHub;
}): Promise<{
  server: ConsoleServer<{ caller: Caller }>;
  listening: Server<undefined>;
}> {
  const { config } = options;
  const runtime = await createRuntime({
    db: options.db,
    store: options.store,
    settings: options.settings,
    hub: options.hub,
    appOrigin: config.ARTIFACTS_APP_ORIGIN,
    contentOrigin: config.ARTIFACTS_CONTENT_ORIGIN,
    assistantToken: config.ARTIFACTS_ASSISTANT_TOKEN,
    ...(config.ARTIFACTS_CLIENT_ROOT === undefined
      ? {}
      : { clientRoot: config.ARTIFACTS_CLIENT_ROOT }),
    bridge: await buildBridge(
      config.ARTIFACTS_APP_ORIGIN,
      config.ARTIFACTS_BRIDGE_PATH,
    ),
    viewer: createViewerAssets(config.ARTIFACTS_VIEWER_DIR),
    listen: { hostname: config.HOST, port: config.PORT },
    // Bun rejects a larger body before it is read. The per-file ceiling is
    // the only request body this service accepts at size.
    maxRequestBodySize: await options.settings.value("maxFileBytes"),
    agents: createArtifactsAgentsReporter({
      baseUrl: config.AGENTS_API_URL,
      token: config.AGENTS_SERVICE_TOKEN,
    }),
    backlinks: {
      trackerApiUrl: config.TRACKER_API_URL,
      incidentsApiUrl: config.INCIDENTS_API_URL,
    },
  });
  const listening = runtime.server.start({ handleSignals: false });
  return { server: runtime.server, listening };
}
