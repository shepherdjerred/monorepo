import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
} from "@shepherdjerred/errors-config/server";
import { initServerTracing } from "@shepherdjerred/errors-config/otel";
import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import { Bootstrap, databasePath } from "./bootstrap.ts";
import { nowSeconds } from "./auth.ts";
import { ChangeQueue } from "./change-queue.ts";
import { Codes } from "./codes/codes.ts";
import { Discord } from "./trips/discord.ts";
import { Forum } from "./trips/forum.ts";
import { internalApp } from "./internal.ts";
import { createStormAccountMetrics, metricsApp } from "./metrics.ts";
import { publicApp } from "./public.ts";
import { SMOKE_ENVIRONMENT, probeListeners } from "./smoke.ts";
import { AccountStore } from "./store.ts";

/** Starts every listener and returns the function that stops them. */
async function start(
  source: Readonly<Record<string, string | undefined>>,
): Promise<() => Promise<void>> {
  initServerErrorReporting();
  const tracing = initServerTracing({ serviceName: "storm-account" });
  const parsed = Bootstrap.safeParse(source);
  if (!parsed.success) {
    throw new Error(
      `Invalid Storm Account bootstrap: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  }
  const env = parsed.data;
  const ports = new Set([
    env.PORT,
    env.STORM_ACCOUNT_INTERNAL_PORT,
    env.STORM_ACCOUNT_METRICS_PORT,
  ]);
  if (ports.size !== 3) {
    throw new Error(
      "Storm Account public, internal, and metrics ports must be distinct",
    );
  }
  const flags = env.FEATURE_FLAGS_MODE === "flags";
  if (flags) await initFeatureFlags({ environment: source });
  const behavior = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("storm-account-enabled", "prod"),
        names: { flag: "storm-account-enabled" },
      },
      redesigned: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "storm-account-redesign-enabled",
          "prod",
        ),
        names: { flag: "storm-account-redesign-enabled" },
      },
      connections: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "storm-account-connected-accounts-enabled",
          "prod",
        ),
        names: { flag: "storm-account-connected-accounts-enabled" },
      },
      forum: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "storm-account-forum-sign-in-enabled",
          "prod",
        ),
        names: { flag: "storm-account-forum-sign-in-enabled" },
      },
    },
    sources: flags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "storm-account",
            kinds: {
              enabled: "boolean",
              redesigned: "boolean",
              connections: "boolean",
              forum: "boolean",
            },
          }),
        }
      : {},
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve the Storm Account flag source");
      },
    },
  });
  const store = new AccountStore(env.STORM_ACCOUNT_DATABASE_PATH);
  const queue = new ChangeQueue(store);
  const metrics = createStormAccountMetrics();
  const linkKey = Buffer.from(env.STORM_ACCOUNT_LOGIN_HMAC_KEY, "base64url");
  const siteOn = () => behavior.value("enabled");
  const codes = new Codes({
    store,
    linkKey,
    enabled: {
      "sign-in": siteOn,
      connect: async () =>
        (await siteOn()) && (await behavior.value("connections")),
    },
    now: nowSeconds,
    count: (outcome) => {
      metrics.codesTotal.inc({ outcome });
    },
  });
  const web = publicApp({
    queue,
    codes,
    loginKey: linkKey,
    origin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
    clientRoot: env.STORM_ACCOUNT_CLIENT_ROOT,
    enabled: siteOn,
    redesigned: () => behavior.value("redesigned"),
    ...(env.STORM_ACCOUNT_FORUM_CLIENT_SECRET === undefined
      ? {}
      : { forumClientSecret: env.STORM_ACCOUNT_FORUM_CLIENT_SECRET }),
    connections: {
      enabled: () => behavior.value("connections"),
      discord:
        env.STORM_ACCOUNT_DISCORD_CLIENT_SECRET === undefined
          ? null
          : new Discord({
              secret: env.STORM_ACCOUNT_DISCORD_CLIENT_SECRET,
              origin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
            }),
      ...(env.STORM_ACCOUNT_FORUM_PASS_KEY === undefined
        ? {}
        : {
            forum: {
              enabled: () => behavior.value("forum"),
              site: new Forum({
                passKey: env.STORM_ACCOUNT_FORUM_PASS_KEY,
                origin: env.STORM_ACCOUNT_FORUM_ORIGIN,
                accountOrigin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
              }),
            },
          }),
    },
    metrics,
  });
  const internal = internalApp(
    queue,
    env.STORM_ACCOUNT_INTERNAL_TOKEN,
    codes,
    metrics,
  );
  const metricsEndpoint = metricsApp(metrics);

  const servers: ReturnType<typeof Bun.serve>[] = [];
  const cleanup = async () => {
    await Promise.all(servers.map((server) => server.stop(true)));
    store.close();
    if (flags) await shutdownFeatureFlags();
    await Promise.all([tracing.shutdown(), flushServerErrors()]);
  };
  try {
    const publicServer = Bun.serve({
      hostname: env.HOST,
      port: env.PORT,
      fetch: web.fetch,
    });
    servers.push(publicServer);
    const internalServer = Bun.serve({
      hostname: env.HOST,
      port: env.STORM_ACCOUNT_INTERNAL_PORT,
      idleTimeout: 45,
      fetch: internal.fetch,
    });
    servers.push(internalServer);
    const metricsServer = Bun.serve({
      hostname: env.HOST,
      port: env.STORM_ACCOUNT_METRICS_PORT,
      fetch: metricsEndpoint.fetch,
    });
    servers.push(metricsServer);
    process.stdout.write(
      `Storm Account listening on ports ${String(publicServer.port)}, ${String(internalServer.port)}, and ${String(metricsServer.port)}\n`,
    );
    return cleanup;
  } catch (error) {
    reportServerError(error);
    await cleanup();
    throw error;
  }
}

const ended = (["discord", "forum"] as const).find((kind) =>
  process.argv.includes(`--end-${kind}-sessions`),
);
if (process.argv.includes("--smoke")) {
  const stop = await start({
    ...SMOKE_ENVIRONMENT,
    STORM_ACCOUNT_CLIENT_ROOT: Bun.env["STORM_ACCOUNT_CLIENT_ROOT"],
  });
  try {
    await probeListeners();
  } finally {
    await stop();
  }
  process.stdout.write("Storm Account smoke passed\n");
} else if (ended === undefined) {
  const stop = await start(Bun.env);
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
} else {
  // Runs beside the live server, on the same database. The README says when.
  const file = databasePath();
  // Opening it would create it, and then say that no sessions had to end.
  if (!(await Bun.file(file).exists()))
    throw new Error(`There is no Storm Account database at ${file}`);
  const store = new AccountStore(file);
  const count = store.endSessionsFrom(ended);
  store.close();
  process.stdout.write(
    `Ended ${String(count)} ${ended === "forum" ? "forum" : "Discord"} sessions\n`,
  );
}
