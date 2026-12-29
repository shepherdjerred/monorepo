import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import { loadBootstrap } from "./config.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import { createPrismaFinanceStore } from "./server/prisma-store.ts";

await runWithServerErrors(() => {
  const config = loadBootstrap();
  initializeObservability(config);
  const prismaStore =
    config.DATABASE_URL === undefined
      ? undefined
      : createPrismaFinanceStore(config.DATABASE_URL);
  const server = startServer(
    config.PORT,
    config.HOST,
    prismaStore === undefined ? undefined : { store: prismaStore },
  );
  const shutdown = () => {
    void (async () => {
      try {
        await server.stop();
      } finally {
        await prismaStore?.disconnect();
        await shutdownObservability();
      }
    })();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  return Promise.resolve();
});
