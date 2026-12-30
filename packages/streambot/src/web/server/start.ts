import path from "node:path";
import type { Config } from "@shepherdjerred/streambot/config/schema.ts";
import { WebSessionStore } from "./session-store.ts";
import { WebPlayback } from "./playback.ts";
import type { WebPlaybackDeps } from "./playback-deps.ts";
import { createWebHandler } from "./api.ts";
import { createWebSupport } from "./support.ts";
import type { BugsinkReporting } from "@shepherdjerred/streambot/observability/bugsink.ts";

export function serveWebHandler(
  port: number,
  handler: (request: Request) => Promise<Response>,
) {
  return Bun.serve({
    hostname: "0.0.0.0",
    port,
    maxRequestBodySize: 16 * 1024,
    // Catalog requests have a 30-second deadline plus browser-tab cleanup.
    // Bun's default 10-second idle timeout otherwise resets them mid-request.
    idleTimeout: 40,
    fetch: handler,
  });
}

export async function startWebServer(
  config: Pick<Config, "web" | "state" | "support">,
  deps: {
    /** The server's own Bugsink reporting; `null` when Bugsink is off. */
    bugsink: BugsinkReporting | null;
    playback: WebPlaybackDeps;
    applicationId: () => string;
    plexPostersEnabled?: (guildId: string, userId: string) => Promise<boolean>;
  },
) {
  const { web: bootstrap, support, state } = config;
  if (bootstrap === undefined) return;
  const assetsDir = path.resolve(import.meta.dirname, "../../..", "dist/web");
  if (!(await Bun.file(path.join(assetsDir, "client/index.html")).exists()))
    throw new Error("Streambot web assets are missing. Run bun run build.");
  const store = new WebSessionStore(
    path.join(state.dir, "streambot-web.sqlite"),
  );
  const handler = createWebHandler({
    bootstrap,
    bugsink: deps.bugsink,
    store,
    playback: new WebPlayback(deps.playback),
    applicationId: deps.applicationId,
    assetsDir,
    support: support === undefined ? undefined : createWebSupport(support),
    ...(deps.plexPostersEnabled === undefined
      ? {}
      : { plexPostersEnabled: deps.plexPostersEnabled }),
  });
  const server = serveWebHandler(bootstrap.port, handler);
  return {
    stop: async () => {
      handler.closeStreams();
      await server.stop(true);
      store.close();
    },
  };
}
