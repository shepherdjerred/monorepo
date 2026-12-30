import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { PrismaClient } from "#prisma/client.ts";
import {
  createBehaviorConfig,
  loadBootstrap,
  machineCredentials,
} from "./config.ts";
import { createDatabaseAdapter } from "./db.ts";
import { supportIngressProxyAddresses } from "./ingress.ts";
import { createApp } from "./server.ts";
import { SupportStore } from "./store/index.ts";

await runWithServerErrors(async () => {
  const config = loadBootstrap();
  await initFeatureFlags();
  const behavior = createBehaviorConfig();
  const credentials = machineCredentials(config);
  const db = new PrismaClient({
    adapter: createDatabaseAdapter(config.DATABASE_URL),
  });
  createApp({
    store: new SupportStore(db),
    credentials,
    repliesEnabled: () => behavior.value("repliesEnabled"),
    ...(config.SUPPORT_BSK_PUBLIC_ORIGIN === undefined
      ? {}
      : {
          bskOrigin: config.SUPPORT_BSK_PUBLIC_ORIGIN,
        }),
    ...(config.SUPPORT_INGRESS_IDENTITY_DIR === undefined
      ? {}
      : {
          trustedProxies: supportIngressProxyAddresses(
            config.SUPPORT_INGRESS_IDENTITY_DIR,
          ),
        }),
    clientRoot: path.resolve(import.meta.dir, "../dist/client"),
    port: config.PORT,
    hostname: config.HOST,
    ready: {
      database: async () => {
        await db.$queryRaw`SELECT 1`;
        return true;
      },
    },
    onShutdown: async () => {
      await Promise.all([db.$disconnect(), shutdownFeatureFlags()]);
    },
  }).start();
});
