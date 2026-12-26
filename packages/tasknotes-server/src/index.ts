import "./bugsink.ts";

import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";
import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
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

let isVoiceNotesEnabled: () => Promise<boolean> = () => Promise.resolve(true);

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

async function start(): Promise<void> {
  const { behavior, shutdown } = await initTaskNotesBehavior();
  isVoiceNotesEnabled = () => behavior.value("voiceNotesEnabled");
  const handleShutdown = async (): Promise<void> => {
    await Promise.allSettled([shutdown(), tracing.shutdown()]);
    process.exit(0);
  };
  process.on("SIGTERM", () => void handleShutdown());
  process.on("SIGINT", () => void handleShutdown());
  const voiceNotesEnabled = await behavior.value("voiceNotesEnabled");
  await updateGauges();
  if (voiceNotesEnabled) {
    await tryRecoverPendingVoiceNotes();
  }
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
  setInterval(() => {
    void refreshLocalState();
  }, 15_000);
  console.log(
    `TaskNotes server listening on ${config.host}:${String(config.port)}`,
  );
}

void start();

export default {
  hostname: config.host,
  port: config.port,
  fetch: app.fetch,
};
