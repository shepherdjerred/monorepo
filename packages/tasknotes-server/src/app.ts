import { Hono } from "hono";
import { createAuthMiddleware } from "./middleware/auth.ts";
import { loggerMiddleware } from "./middleware/logger.ts";
import { metricsMiddleware } from "./middleware/metrics.ts";
import {
  createHealthRoutes,
  type HealthRouteOptions,
} from "./routes/health.ts";
import { requireAdminPrincipal } from "./v1/request-context.ts";
import { v1Routes } from "./v1/routes.ts";
import type { FacetStore } from "./v1/types.ts";
import type { VoiceNoteProcessor } from "./v1/voice-notes/processor.ts";
import { mountWebUi } from "./web-ui.ts";

export type CreateFacetAppOptions = {
  store: FacetStore;
  voiceNoteProcessor?: VoiceNoteProcessor | undefined;
  isVoiceNotesEnabled?: (() => Promise<boolean>) | undefined;
  getAuthToken?: (() => string) | undefined;
  /** Dependency checks for `/readyz`; see `HealthRouteOptions.readyChecks`. */
  readyChecks?: HealthRouteOptions["readyChecks"];
  enableRequestLogging?: boolean | undefined;
  /** Built `tasknotes-web` directory. Omitted when the client has not been built. */
  webRoot?: string | undefined;
};

export function createFacetApp(options: CreateFacetAppOptions): Hono {
  const app = new Hono();

  if (options.enableRequestLogging === true) {
    app.use("*", loggerMiddleware);
  }
  app.use("*", metricsMiddleware);
  app.use(
    "*",
    createAuthMiddleware({
      store: options.store,
      getAuthToken: options.getAuthToken,
    }),
  );

  app.route(
    "/",
    createHealthRoutes({
      store: options.store,
      getAuthToken: options.getAuthToken,
      readyChecks: options.readyChecks,
    }),
  );
  app.route(
    "/",
    v1Routes({
      store: options.store,
      voiceNoteProcessor: options.voiceNoteProcessor,
      isVoiceNotesEnabled: options.isVoiceNotesEnabled,
    }),
  );

  app.get("/api/engine-status", async (c) => {
    const adminDenied = requireAdminPrincipal(c);
    if (adminDenied !== null) {
      return adminDenied;
    }
    const tasks = await options.store.countActiveTasks();
    return c.json({
      status: "ok",
      storage: "postgres",
      configSource: "postgres",
      tasks,
      skippedFiles: [],
    });
  });

  if (options.webRoot !== undefined) {
    mountWebUi(app, options.webRoot);
  }

  return app;
}
