import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
  runCliPrismaMigrations,
} from "@shepherdjerred/prisma-migrator";
import { createBehaviorConfig, loadBootstrap } from "./config.ts";
import { createPrismaClient } from "./db.ts";
import { createRuntimeModelClassifier } from "./engine/stage2-classifier.ts";
import { createMailboxClient } from "./mailbox/client.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { createApp, startServer } from "./server.ts";
import { AntispamProcessor } from "./service/processor.ts";
import { InMemoryAntispamRepository } from "./store/memory-repository.ts";
import { PrismaAntispamRepository } from "./store/prisma-repository.ts";
import {
  DEFAULT_CONSUMER_ID,
  type AntispamRepository,
} from "./store/repository.ts";
import type { MailboxClientPort } from "./mailbox/client.ts";

const SSE_INITIAL_BACKOFF_MS = 2000;
const SSE_MAX_BACKOFF_MS = 60_000;

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function startLiveMailboxSseLoop(params: {
  readonly mailbox: MailboxClientPort;
  readonly repository: AntispamRepository;
  readonly processor: AntispamProcessor;
  readonly signal: AbortSignal;
}): void {
  const { mailbox, repository, processor, signal } = params;
  const isAborted = () => signal.aborted;
  void (async () => {
    let attempt = 0;
    while (!isAborted()) {
      const backoffMs = Math.min(
        SSE_INITIAL_BACKOFF_MS * 2 ** attempt,
        SSE_MAX_BACKOFF_MS,
      );
      try {
        let cursor = await repository.getCursor(DEFAULT_CONSUMER_ID);
        await mailbox.streamEvents(
          cursor,
          async (event) => {
            await processor.processEvent(event);
            if (event.eventSeq > cursor) {
              cursor = event.eventSeq;
              await repository.setCursor(DEFAULT_CONSUMER_ID, cursor);
            }
          },
          signal,
        );
        attempt = 0;
      } catch (error) {
        if (isAborted()) break;
        attempt = Math.min(attempt + 1, 6);
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          JSON.stringify({
            message: "antispam_mailbox_sse_disconnected",
            service: "antispam",
            error: message,
            retryInMs: backoffMs,
          }),
        );
      }
      if (!(await sleepAbortable(backoffMs, signal))) {
        break;
      }
    }
  })();
}

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/antispam";

function resolveAntispamMigrationsDir(): string {
  return resolveMigrationsDir(
    "ANTISPAM_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../prisma/migrations"),
  );
}

async function runAntispamSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const prisma = createPrismaClient(SMOKE_DATABASE_URL);
  const repository = new PrismaAntispamRepository(prisma);
  const server = createApp({
    repository,
    clientRoot: clientRoot ?? path.resolve(import.meta.dir, "../dist/client"),
    hostname: "127.0.0.1",
    port: 0,
  });

  const listener = server.start({ handleSignals: false });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(listener.port)}`,
    });
  } finally {
    await server.stop();
    await prisma.$disconnect();
  }

  process.stdout.write(
    `antispam smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

async function syncAccountsSafe(processor: AntispamProcessor): Promise<void> {
  try {
    await processor.syncAccounts();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      JSON.stringify({
        message: "antispam_initial_account_sync_failed",
        service: "antispam",
        error: message,
      }),
    );
  }
}

async function runAntispamMain(): Promise<void> {
  await runWithServerErrors(async () => {
    const config = loadBootstrap();
    const clientRoot = Bun.env["ANTISPAM_CLIENT_ROOT"]?.trim();
    initializeObservability(config);

    const useFlags =
      config.FEATURE_FLAGS_MODE !== undefined &&
      config.FEATURE_FLAGS_MODE !== "disabled";

    if (useFlags) {
      await initFeatureFlags({
        environment: Bun.env,
        onInitializationFailure: (message) => {
          console.warn(
            JSON.stringify({
              message: "antispam_flags_init_failed",
              service: "antispam",
              error: message,
            }),
          );
        },
      });
    }

    const behavior = createBehaviorConfig(useFlags);
    const prisma =
      config.DATABASE_URL === undefined
        ? undefined
        : createPrismaClient(config.DATABASE_URL);
    const repository =
      prisma === undefined
        ? new InMemoryAntispamRepository()
        : new PrismaAntispamRepository(prisma);

    const mailbox = createMailboxClient({
      baseUrl: config.MAILBOX_URL,
      ...(config.MAILBOX_TOKEN === undefined
        ? {}
        : { token: config.MAILBOX_TOKEN }),
    });

    const classifyWithModel =
      config.LLM_GATEWAY_API_KEY === undefined
        ? undefined
        : createRuntimeModelClassifier(
            createLlmRuntime({
              service: "antispam",
              appName: "antispam",
              credentials: {
                gateway: {
                  url: config.LLM_GATEWAY_URL,
                  apiKey: config.LLM_GATEWAY_API_KEY,
                  caller: "antispam",
                },
              },
            }),
          );

    const processor = new AntispamProcessor({
      repository,
      mailbox,
      getFlags: behavior.pipelineFlags,
      ...(classifyWithModel === undefined ? {} : { classifyWithModel }),
    });

    const sseAbort = new AbortController();
    if (config.MAILBOX_TOKEN !== undefined) {
      await syncAccountsSafe(processor);
      startLiveMailboxSseLoop({
        mailbox,
        repository,
        processor,
        signal: sseAbort.signal,
      });
    }

    startServer(config.PORT, config.HOST, {
      ...(clientRoot !== undefined && clientRoot.length > 0
        ? { clientRoot }
        : {}),
      repository,
      mailbox,
      processor,
      reportingConfig: {
        spamcopSubmitAddress: config.SPAMCOP_SUBMIT_ADDRESS,
        abuseIpDbApiKey: config.ABUSEIPDB_API_KEY,
        mailApiUrl: config.MAIL_API_URL,
        mailApiToken: config.MAIL_API_TOKEN,
      },
      getFlags: behavior.pipelineFlags,
      ...(classifyWithModel === undefined ? {} : { classifyWithModel }),
      ...(prisma === undefined
        ? {}
        : {
            ready: {
              database: async () => {
                await prisma.$queryRaw`SELECT 1`;
                return true;
              },
            },
          }),
      onShutdown: async () => {
        sseAbort.abort();
        await Promise.all([
          prisma?.$disconnect(),
          useFlags ? shutdownFeatureFlags() : Promise.resolve(),
          shutdownObservability(),
        ]);
      },
    });
  });
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ANTISPAM_CLIENT_ROOT"]?.trim();
  await runAntispamSmoke(
    resolveAntispamMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "antispam",
    migrationsDir: resolveAntispamMigrationsDir(),
  });
} else {
  await runAntispamMain();
}
