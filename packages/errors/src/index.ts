import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createIngestRateLimiter } from "#domain/rate-limit.ts";
import { behaviorConfig, BootstrapSchema } from "#infrastructure/config.ts";
import {
  createDatabase,
  createPrismaErrorsRepository,
} from "#infrastructure/db.ts";
import { createInMemoryErrorsRepository } from "#infrastructure/in-memory-db.ts";
import {
  createMailOutboxClient,
  dispatchPendingOutbox,
} from "#infrastructure/mail-outbox.ts";
import {
  createErrorsMetrics,
  initializeTelemetry,
  shutdownTelemetry,
} from "#infrastructure/telemetry.ts";
import { createTrackerIssueClient } from "#infrastructure/tracker-client.ts";
import { createAdminServer } from "#server/admin-app.ts";
import { createIngestApp } from "#server/ingest-app.ts";

const effectiveEnv: Record<string, string | undefined> = {};
for (const [key, value] of Object.entries(Bun.env)) {
  if (typeof value === "string") {
    effectiveEnv[key] = value;
  }
}

const rawDbUrl = effectiveEnv["DATABASE_URL"];
const hasDatabaseUrl = rawDbUrl !== undefined && rawDbUrl.trim().length > 0;
if (!hasDatabaseUrl) {
  effectiveEnv["DATABASE_URL"] =
    "postgresql://smoke:smoke@127.0.0.1:15432/errors";
  const rawMode = effectiveEnv["FEATURE_FLAGS_MODE"];
  if (rawMode === undefined || rawMode.trim().length === 0) {
    effectiveEnv["FEATURE_FLAGS_MODE"] = "disabled";
  }
}

const config = BootstrapSchema.parse(effectiveEnv);
const flagsDisabled = config.FEATURE_FLAGS_MODE === "disabled";

await initFeatureFlags({
  environment: effectiveEnv,
  onInitializationFailure: (message) => {
    console.warn(
      JSON.stringify({
        message: "errors_feature_flags_init_failed",
        detail: message,
      }),
    );
  },
});

const behavior = behaviorConfig(config.ENVIRONMENT, flagsDisabled);
initializeTelemetry(config, await behavior.value("telemetryEnabled"));

const metrics = createErrorsMetrics();
const onCanonicalProjectConflicts = (
  conflicts: readonly { id: number; slug: string }[],
) => {
  metrics.canonicalProjectConflicts.set(conflicts.length);
  if (conflicts.length > 0) {
    console.error(
      JSON.stringify({
        message: "errors_canonical_projects_quarantined",
        projects: conflicts.map(({ id, slug }) => ({ id, slug })),
      }),
    );
  }
};
const repo = hasDatabaseUrl
  ? createPrismaErrorsRepository(createDatabase(config.DATABASE_URL), {
      publicIngestOrigin: config.PUBLIC_INGEST_ORIGIN,
      consolePublicOrigin: config.CONSOLE_PUBLIC_ORIGIN,
      onCanonicalProjectConflicts,
    })
  : createInMemoryErrorsRepository({
      publicIngestOrigin: config.PUBLIC_INGEST_ORIGIN,
      consolePublicOrigin: config.CONSOLE_PUBLIC_ORIGIN,
      healthy: () => false,
      onCanonicalProjectConflicts,
    });

const mailClient =
  config.MAIL_API_URL === undefined || config.MAIL_API_TOKEN === undefined
    ? null
    : createMailOutboxClient({
        baseUrl: config.MAIL_API_URL,
        token: config.MAIL_API_TOKEN,
        from: config.MAIL_FROM,
        to: config.MAIL_TO,
      });

const trackerClient = createTrackerIssueClient({
  apiUrl: config.TRACKER_API_URL,
  publicUrl: config.TRACKER_PUBLIC_URL,
});

const sharedRateLimiter = createIngestRateLimiter();

let outboxFlushInFlight = false;
let pendingReflush = false;
function triggerOutboxFlush(): void {
  if (mailClient === null) {
    return;
  }
  if (outboxFlushInFlight) {
    pendingReflush = true;
    return;
  }
  outboxFlushInFlight = true;
  void (async () => {
    try {
      await dispatchPendingOutbox({
        repo,
        mail: mailClient,
        consolePublicOrigin: config.CONSOLE_PUBLIC_ORIGIN,
        emailNotificationsEnabled: () =>
          behavior.value("emailNotificationsEnabled"),
      });
    } catch (error) {
      console.warn(
        JSON.stringify({
          message: "errors_outbox_flush_failed",
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
    } finally {
      outboxFlushInFlight = false;
      if (pendingReflush) {
        pendingReflush = false;
        triggerOutboxFlush();
      }
    }
  })();
}

// Verify the canonical DSNs before listening; conflicting IDs are quarantined
// while unaffected projects remain available and an independent alert fires.
const seededCount = await repo.seedCanonicalProjects();
console.warn(
  JSON.stringify({
    message: "errors_canonical_projects_seeded",
    inserted: seededCount,
  }),
);
triggerOutboxFlush();

const ingestServer =
  config.ERRORS_INGEST_PORT === undefined
    ? undefined
    : Bun.serve({
        hostname: config.HOST,
        port: config.ERRORS_INGEST_PORT,
        fetch: createIngestApp({
          repo,
          ingestEnabled: () => behavior.value("ingestEnabled"),
          rateLimiter: sharedRateLimiter,
          metrics,
          onOutboxQueued: triggerOutboxFlush,
        }).fetch,
      });

const adminServer = createAdminServer({
  repo,
  trackerClient,
  trackerCreationEnabled: () => behavior.value("trackerCreationEnabled"),
  ingestEnabled: () => behavior.value("ingestEnabled"),
  rateLimiter: sharedRateLimiter,
  metrics,
  machineToken: config.ERRORS_MACHINE_TOKEN,
  consolePublicOrigin: config.CONSOLE_PUBLIC_ORIGIN,
  bugsinkImportUrl: config.BUGSINK_IMPORT_URL,
  bugsinkImportToken: config.BUGSINK_IMPORT_TOKEN,
  onOutboxQueued: triggerOutboxFlush,
  hostname: config.HOST,
  port: config.PORT,
  // The kit stops the console listener first, then everything else.
  onShutdown: async () => {
    if (ingestServer !== undefined) {
      await ingestServer.stop();
    }
    await repo.close();
    await shutdownFeatureFlags();
    await shutdownTelemetry();
  },
});

// Listens, and drains then closes everything above on SIGTERM or SIGINT.
const adminListener = adminServer.start();

console.warn(
  JSON.stringify({
    message: "errors_started",
    host: config.HOST,
    port: adminListener.port,
    ingestPort: ingestServer?.port ?? null,
  }),
);
