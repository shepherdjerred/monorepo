import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { PrismaClient } from "#prisma/client.ts";
import {
  BSK_FEEDBACK_MAX_BODY_BYTES,
  createBskFeedback,
} from "./adapters/bsk-feedback.ts";
import { createCodeDraftGenerator } from "./code-drafts/generate.ts";
import {
  createBehaviorConfig,
  loadBootstrap,
  machineCredentials,
} from "./config.ts";
import { createDatabaseAdapter } from "./db.ts";
import { supportIngressProxyAddresses } from "./ingress.ts";
import { createApp } from "./server.ts";
import { SupportStore } from "./store/index.ts";
import { trackerLifecycleReader } from "./adapters/tracker-lifecycle.ts";

await runWithServerErrors(async () => {
  const config = loadBootstrap();
  await initFeatureFlags();
  const behavior = createBehaviorConfig();
  const credentials = machineCredentials(config);
  const db = new PrismaClient({
    adapter: createDatabaseAdapter(config.DATABASE_URL),
  });
  const store = new SupportStore(db);
  const origin = config.SUPPORT_BSK_PUBLIC_ORIGIN;
  const feedbackServer =
    origin === undefined
      ? undefined
      : Bun.serve({
          hostname: config.HOST,
          port: config.SUPPORT_BSK_PORT,
          maxRequestBodySize: BSK_FEEDBACK_MAX_BODY_BYTES,
          fetch: createBskFeedback(origin, (event) => store.ingest(event))
            .fetch,
        });
  createApp({
    store,
    credentials,
    repliesEnabled: () => behavior.value("repliesEnabled"),
    codeDrafts: createCodeDraftGenerator(config.SUPPORT_CODE_CHECKOUT_DIR),
    codeDraftsEnabled: () => behavior.value("codeDraftsEnabled"),
    trackerLifecycle: trackerLifecycleReader(config.SUPPORT_TRACKER_URL),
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
      await feedbackServer?.stop();
      await Promise.all([db.$disconnect(), shutdownFeatureFlags()]);
    },
  }).start();
});
