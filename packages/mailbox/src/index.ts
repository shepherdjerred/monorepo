import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import { PrismaConsumerTokenStore } from "./auth/prisma-token-store.ts";
import { loadBootstrap } from "./config.ts";
import {
  initializeObservability,
  shutdownObservability,
} from "./observability.ts";
import { startServer } from "./server.ts";
import {
  createMailboxPrismaClient,
  PrismaMailboxStore,
} from "./sync/prisma-store.ts";

function bootMailbox(): Promise<void> {
  const cfg = loadBootstrap();
  initializeObservability(cfg);
  const prisma =
    cfg.DATABASE_URL === undefined
      ? undefined
      : createMailboxPrismaClient(cfg.DATABASE_URL);
  const dbStore =
    prisma === undefined ? undefined : new PrismaMailboxStore(prisma);
  const dbTokenStore =
    prisma === undefined ? undefined : new PrismaConsumerTokenStore(prisma);
  const httpServer = startServer(
    cfg.PORT,
    cfg.HOST,
    dbStore === undefined || dbTokenStore === undefined
      ? undefined
      : { store: dbStore, tokenStore: dbTokenStore },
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
