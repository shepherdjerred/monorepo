import path from "node:path";
import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import { ChangeQueue } from "./change-queue.ts";
import { internalApp } from "./internal.ts";
import { publicApp } from "./public.ts";
import { AccountStore } from "./store.ts";

const Port = z.coerce.number().int().min(1).max(65_535);
const Bootstrap = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: Port.default(7424),
  STORM_ACCOUNT_INTERNAL_PORT: Port.default(7425),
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
  STORM_ACCOUNT_LOGIN_HMAC_KEY: z.string().regex(/^[\w-]{43}$/u),
  STORM_ACCOUNT_INTERNAL_TOKEN: z.string().regex(/^\S{32,}$/u),
  FEATURE_FLAGS_MODE: z.enum(["disabled", "flags"]).default("disabled"),
});

async function main(): Promise<void> {
  const parsed = Bootstrap.safeParse(Bun.env);
  if (!parsed.success) {
    throw new Error(
      `Invalid Storm Account bootstrap: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  }
  const env = parsed.data;
  if (env.PORT === env.STORM_ACCOUNT_INTERNAL_PORT) {
    throw new Error(
      "Storm Account public and internal ports must be different",
    );
  }
  const flags = env.FEATURE_FLAGS_MODE === "flags";
  if (flags) await initFeatureFlags({ environment: Bun.env });
  const behavior = defineConfig({
    definition: {
      enabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("storm-account-enabled", "prod"),
        names: { flag: "storm-account-enabled" },
      },
    },
    sources: flags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "storm-account",
            kinds: { enabled: "boolean" },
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
  const web = publicApp({
    queue,
    loginKey: Buffer.from(env.STORM_ACCOUNT_LOGIN_HMAC_KEY, "base64url"),
    origin: env.STORM_ACCOUNT_PUBLIC_ORIGIN,
    clientRoot: path.resolve(import.meta.dir, "../client"),
    enabled: () => behavior.value("enabled"),
  });
  const internal = internalApp(queue, env.STORM_ACCOUNT_INTERNAL_TOKEN);

  const publicServer = Bun.serve({
    hostname: env.HOST,
    port: env.PORT,
    fetch: web.fetch,
  });
  try {
    const internalServer = Bun.serve({
      hostname: env.HOST,
      port: env.STORM_ACCOUNT_INTERNAL_PORT,
      idleTimeout: 45,
      fetch: internal.fetch,
    });
    process.stdout.write(
      `Storm Account listening on ports ${String(publicServer.port)} and ${String(internalServer.port)}\n`,
    );
    const stop = async () => {
      await Promise.all([publicServer.stop(true), internalServer.stop(true)]);
      store.close();
      if (flags) await shutdownFeatureFlags();
    };
    process.once("SIGTERM", () => void stop());
    process.once("SIGINT", () => void stop());
  } catch (error) {
    await publicServer.stop(true);
    store.close();
    if (flags) await shutdownFeatureFlags();
    throw error;
  }
}

await main();
