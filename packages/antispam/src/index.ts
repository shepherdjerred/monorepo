import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import { createBehaviorConfig, loadBootstrap } from "./config.ts";
import { createPrismaClient } from "./db.ts";
import { createRuntimeModelClassifier } from "./engine/stage2-classifier.ts";
import { createMailboxClient } from "./mailbox/client.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import { InMemoryAntispamRepository } from "./store/memory-repository.ts";
import { PrismaAntispamRepository } from "./store/prisma-repository.ts";

await runWithServerErrors(async () => {
  const config = loadBootstrap();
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

  startServer(config.PORT, config.HOST, {
    repository,
    mailbox,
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
      await Promise.all([
        prisma?.$disconnect(),
        useFlags ? shutdownFeatureFlags() : Promise.resolve(),
        shutdownObservability(),
      ]);
    },
  });
});
