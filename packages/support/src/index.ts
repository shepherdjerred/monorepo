import path from "node:path";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { PrismaClient } from "#prisma/client.ts";
import {
  createContentModeration,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime";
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
import { installModerationRoutes } from "./router/moderation.ts";
import { createScoutImageReader } from "./adapters/scout-image-reader.ts";
import { createApp, SUPPORT_BROWSER_ORIGIN } from "./server.ts";
import { SupportStore } from "./store/index.ts";
import { trackerClients } from "./adapters/tracker.ts";

await runWithServerErrors(async () => {
  const config = loadBootstrap();
  await initFeatureFlags();
  const behavior = createBehaviorConfig();
  const credentials = machineCredentials(config);
  const db = new PrismaClient({
    adapter: createDatabaseAdapter(config.DATABASE_URL),
  });
  const { gateway } = providerCredentialsFromEnv();
  const moderationKey = config.SUPPORT_MODERATION_GATEWAY_KEY;
  const classify =
    gateway === undefined || moderationKey === undefined
      ? undefined
      : createContentModeration({
          credentials: {
            gateway: {
              ...gateway,
              apiKey: moderationKey,
              caller: "support-moderation",
            },
          },
        });
  const targets = {
    ...(config.SUPPORT_SCOUT_PROD_IMAGE_ORIGIN === undefined ||
    config.SUPPORT_SCOUT_PROD_IMAGE_TOKEN === undefined
      ? {}
      : {
          prod: {
            origin: config.SUPPORT_SCOUT_PROD_IMAGE_ORIGIN,
            token: config.SUPPORT_SCOUT_PROD_IMAGE_TOKEN,
          },
        }),
    ...(config.SUPPORT_SCOUT_BETA_IMAGE_ORIGIN === undefined ||
    config.SUPPORT_SCOUT_BETA_IMAGE_TOKEN === undefined
      ? {}
      : {
          beta: {
            origin: config.SUPPORT_SCOUT_BETA_IMAGE_ORIGIN,
            token: config.SUPPORT_SCOUT_BETA_IMAGE_TOKEN,
          },
        }),
  };
  const moderationEnabled = async () => {
    const enabled = await behavior.value("moderationEnabled");
    if (
      enabled &&
      (classify === undefined ||
        targets.prod === undefined ||
        targets.beta === undefined ||
        config.SUPPORT_MODERATION_WORKER_TOKEN === undefined)
    )
      throw new Error(
        "Support moderation is enabled without its production credentials",
      );
    return enabled;
  };
  const store = new SupportStore(db, moderationEnabled);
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
    moderationRoutes: (app) => {
      installModerationRoutes(app, {
        db,
        origin: SUPPORT_BROWSER_ORIGIN,
        enabled: moderationEnabled,
        classify,
        readImage: createScoutImageReader(targets),
      });
    },
    repliesEnabled: () => behavior.value("repliesEnabled"),
    codeDrafts: createCodeDraftGenerator(config.SUPPORT_CODE_CHECKOUT_DIR),
    codeDraftsEnabled: () => behavior.value("codeDraftsEnabled"),
    ...trackerClients(
      config.SUPPORT_TRACKER_URL,
      config.SUPPORT_TRACKER_ISSUES_TOKEN,
    ),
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
