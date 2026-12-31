import path from "node:path";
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
import { ChangeQueue } from "./change-queue.ts";
import { Discord } from "./discord.ts";
import { internalApp } from "./internal.ts";
import { createStormAccountMetrics, metricsApp } from "./metrics.ts";
import { publicApp } from "./public.ts";
import { SMOKE_ENVIRONMENT, probeListeners } from "./smoke.ts";
import { AccountStore } from "./store.ts";

const Port = z.coerce.number().int().min(1).max(65_535);
const Bootstrap = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: Port.default(7424),
  STORM_ACCOUNT_INTERNAL_PORT: Port.default(7425),
  STORM_ACCOUNT_METRICS_PORT: Port.default(9464),
  STORM_ACCOUNT_PUBLIC_ORIGIN: z.url().refine((value) => {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.origin === value
    );
  }),
  STORM_ACCOUNT_DATABASE_PATH: z
    .string()
    .min(1)
    .default("/var/lib/storm-account/account.sqlite"),
  // A compiled executable has no directory of its own, so the image sets this.
  STORM_ACCOUNT_CLIENT_ROOT: z
    .string()
    .min(1)
    .default(path.resolve(import.meta.dir, "../client")),
  STORM_ACCOUNT_LOGIN_HMAC_KEY: z.string().regex(/^[\w-]{43}$/u),
  STORM_ACCOUNT_INTERNAL_TOKEN: z.string().regex(/^\S{32,}$/u),
  // Absent until the deployment supplies it. The flag stays off until then.
  STORM_ACCOUNT_DISCORD_CLIENT_SECRET: z.string().min(1).optional(),
  FEATURE_FLAGS_MODE: z.enum(["disabled", "flags"]).default("disabled"),
});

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
      connections: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "storm-account-connected-accounts-enabled",
          "prod",
        ),
        names: { flag: "storm-account-connected-accounts-enabled" },
      },
    },
    sources: flags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "storm-account",
            kinds: { enabled: "boolean", connections: "boolean" },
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
  const web = publicApp({
    queue,
    loginKey: Buffer.from(env.STORM_ACCOUNT_LOGIN_HMAC_KEY, "base64url"),
    origin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
    clientRoot: env.STORM_ACCOUNT_CLIENT_ROOT,
    enabled: () => behavior.value("enabled"),
    connections: {
      enabled: () => behavior.value("connections"),
      discord:
        env.STORM_ACCOUNT_DISCORD_CLIENT_SECRET === undefined
          ? null
          : new Discord({
              secret: env.STORM_ACCOUNT_DISCORD_CLIENT_SECRET,
              origin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
            }),
    },
    metrics,
  });
  const internal = internalApp(
    queue,
    env.STORM_ACCOUNT_INTERNAL_TOKEN,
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
} else if (process.argv.includes("--end-discord-sessions")) {
  // Runs beside the live server, on the same database. The README says when.
  const file = Bootstrap.shape.STORM_ACCOUNT_DATABASE_PATH.parse(
    Bun.env["STORM_ACCOUNT_DATABASE_PATH"],
  );
  // Opening it would create it, and then say that no sessions had to end.
  if (!(await Bun.file(file).exists()))
    throw new Error(`There is no Storm Account database at ${file}`);
  const store = new AccountStore(file);
  const ended = store.endSessionsFrom("discord");
  store.close();
  process.stdout.write(`Ended ${String(ended)} Discord sessions\n`);
} else {
  const stop = await start(Bun.env);
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
}
