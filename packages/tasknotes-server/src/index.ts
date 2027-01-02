import "./bugsink.ts";

import path from "node:path";
import { initServerTracing } from "@shepherdjerred/errors-config/otel";
import { reportRepeatingFailure } from "@shepherdjerred/errors-config/server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import { createFacetApp } from "./app.ts";
import { config, initTaskNotesBehavior, selectStore } from "./config.ts";
import { createDatabase } from "./infrastructure/database.ts";
import {
  LlmRuntimeVoiceNoteAnalyzer,
  OpenAiAudioTranscriber,
} from "./infrastructure/voice-note-ai.ts";
import { tasksTotal, uptimeSeconds } from "./metrics.ts";
import { InMemoryFacetStore } from "./v1/stores/in-memory-store.ts";
import { PrismaFacetStore } from "./v1/stores/prisma-store.ts";
import { VoiceNoteProcessor } from "./v1/voice-notes/processor.ts";
import { requireWebRoot, webIndexExists, webRootPath } from "./web-ui.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/tasknotes";
const defaultVoiceNotesEnabled = (): Promise<boolean> => Promise.resolve(true);

function resolveTaskNotesMigrationsDir(): string {
  return resolveMigrationsDir(
    "TASKNOTES_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

async function runTaskNotesSmoke(migrationsDir: string): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const webRoot = webRootPath();
  requireWebRoot(webRoot);

  // Exercise Prisma client + pg adapter wiring in the compiled binary.
  const database = createDatabase(SMOKE_DATABASE_URL);
  const store = new InMemoryFacetStore();
  const app = createFacetApp({
    store,
    enableRequestLogging: false,
    webRoot,
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });

  try {
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const [health, page] = await Promise.all([
      fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5000) }),
      fetch(`${origin}/`, { signal: AbortSignal.timeout(5000) }),
    ]);
    const html = await page.text();
    if (!health.ok || !page.ok || !html.includes('<div id="root">')) {
      throw new Error(
        `tasknotes-server smoke failed (health=${String(health.status)}, page=${String(page.status)})`,
      );
    }
    const asset = /src="([^"]+\.js)"/u.exec(html)?.[1];
    if (asset === undefined) {
      throw new Error("tasknotes-server HTML shell missing JS bundle script");
    }
    const assetRes = await fetch(new URL(asset, origin), {
      signal: AbortSignal.timeout(5000),
    });
    if (!assetRes.ok) {
      throw new Error(
        `tasknotes-server JS bundle ${asset} returned ${String(assetRes.status)}`,
      );
    }
  } finally {
    await server.stop(true);
    await database.$disconnect();
  }

  process.stdout.write(
    `tasknotes-server smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

async function startTaskNotesServer(): Promise<void> {
  const storeSelection = selectStore(Bun.env, Bun.argv.slice(2));
  const database =
    storeSelection.kind === "database"
      ? createDatabase(storeSelection.databaseUrl)
      : undefined;
  const v1Store =
    database === undefined
      ? new InMemoryFacetStore()
      : new PrismaFacetStore(database);

  const webRoot = webRootPath();
  if (Bun.env.NODE_ENV === "production") {
    requireWebRoot(webRoot);
  }

  const voiceNoteProcessor = new VoiceNoteProcessor({
    store: v1Store,
    transcriber: new OpenAiAudioTranscriber(),
    analyzer: new LlmRuntimeVoiceNoteAnalyzer(),
  });

  let isVoiceNotesEnabled: () => Promise<boolean> = defaultVoiceNotesEnabled;

  const app = createFacetApp({
    store: v1Store,
    // `/readyz` reports the database down so Kubernetes stops routing to a pod
    // whose store is unreachable. The `--fixture` twin has nothing to lose.
    ...(database === undefined
      ? {}
      : {
          readyChecks: {
            database: async () => {
              await database.$queryRaw`SELECT 1`;
            },
          },
        }),
    voiceNoteProcessor,
    isVoiceNotesEnabled: () => isVoiceNotesEnabled(),
    enableRequestLogging: true,
    ...(webIndexExists(webRoot) ? { webRoot } : {}),
  });

  const startTime = Date.now();

  async function updateGauges(): Promise<void> {
    try {
      const total = await v1Store.countActiveTasks();
      tasksTotal.set(total);
      uptimeSeconds.set(Math.round((Date.now() - startTime) / 1000));
    } catch (error: unknown) {
      reportRepeatingFailure("gauge_update_failed", error, {
        operation: "update-gauges",
      });
    }
  }

  let voiceNotesRecovered = false;
  let recoveringVoiceNotes = false;

  async function tryRecoverPendingVoiceNotes(): Promise<void> {
    if (voiceNotesRecovered || recoveringVoiceNotes) {
      return;
    }
    recoveringVoiceNotes = true;
    try {
      await voiceNoteProcessor.recoverPending();
      voiceNotesRecovered = true;
    } catch (error: unknown) {
      reportRepeatingFailure("voice_note_recovery_failed", error, {
        operation: "recover-voice-notes",
      });
    } finally {
      recoveringVoiceNotes = false;
    }
  }

  const tracing = initServerTracing({ serviceName: "tasknotes-server" });
  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    fetch: app.fetch,
  });

  const { behavior, shutdown } = await initTaskNotesBehavior();
  isVoiceNotesEnabled = () => behavior.value("voiceNotesEnabled");
  // Process-local Prometheus gauge refresh (active task count & process uptime)
  // plus one-shot startup crash-recovery retry for in-flight voice notes.
  // Not a durable recurring business schedule (those live in packages/temporal).
  const refreshLocalState = async (): Promise<void> => {
    try {
      await updateGauges();
      if (!voiceNotesRecovered && (await behavior.value("voiceNotesEnabled"))) {
        await tryRecoverPendingVoiceNotes();
      }
    } catch (error) {
      reportRepeatingFailure("local_state_refresh_failed", error, {
        operation: "refresh-local-state",
      });
    }
  };
  const refreshTimer = setInterval(() => {
    void refreshLocalState();
  }, 15_000);

  const handleShutdown = async (): Promise<void> => {
    clearInterval(refreshTimer);
    await Promise.allSettled([
      server.stop(),
      shutdown(),
      tracing.shutdown(),
      database?.$disconnect(),
    ]);
    process.exit(0);
  };
  process.on("SIGTERM", () => void handleShutdown());
  process.on("SIGINT", () => void handleShutdown());

  const voiceNotesEnabled = await behavior.value("voiceNotesEnabled");
  await updateGauges();
  if (voiceNotesEnabled) {
    await tryRecoverPendingVoiceNotes();
  }
  console.log(
    `TaskNotes server listening on ${config.host}:${String(server.port)}`,
  );
}

if (process.argv.includes("--smoke")) {
  await runTaskNotesSmoke(resolveTaskNotesMigrationsDir());
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "tasknotes-server",
    migrationsDir: resolveTaskNotesMigrationsDir(),
  });
} else {
  await startTaskNotesServer();
}
