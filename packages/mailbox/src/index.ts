import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import { loadBootstrap } from "./config.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import { createPrismaMailboxStore } from "./sync/prisma-store.ts";

function bootMailbox(): Promise<void> {
  const cfg = loadBootstrap();
  initializeObservability(cfg);
  const dbStore =
    cfg.DATABASE_URL === undefined
      ? undefined
      : createPrismaMailboxStore(cfg.DATABASE_URL);
  const httpServer = startServer(
    cfg.PORT,
    cfg.HOST,
    dbStore === undefined ? undefined : { store: dbStore },
  );
  const stopAll = () => {
    void (async () => {
      try {
        await httpServer.stop();
      } finally {
        await dbStore?.disconnect();
        await shutdownObservability();
      }
    })();
  };
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, stopAll);
  }
  return Promise.resolve();
}

await runWithServerErrors(bootMailbox);
