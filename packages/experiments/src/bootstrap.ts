import path from "node:path";
import { defineConfig } from "@shepherdjerred/config";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { z } from "zod";
import {
  createInternalExperimentServer,
  createPublicExperimentServer,
} from "./app.ts";
import { createOperatorVerifier } from "./operator-identity.ts";
import { createPostgresExperimentStore } from "./postgres.ts";

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const port = z.coerce.number().int().min(1024).max(65_535);
const optionalHttpUrl = z.preprocess(
  emptyToUndefined,
  z.url({ protocol: /^https?$/u }).optional(),
);
const config = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/u }),
    HOST: z.string().min(1).default("0.0.0.0"),
    PORT: port.default(7407),
    INTERNAL_PORT: port.default(7408),
    EXPERIMENTS_MACHINE_TOKEN: z.string().min(1),
    EXPERIMENTS_HUB_TOKEN: z.string().min(1),
    EXPERIMENTS_PUBLIC_ORIGIN: z.url({ protocol: /^https?$/u }),
    EXPERIMENTS_INGRESS_IDENTITY_DIR: z.string().min(1),
    EXPERIMENTS_CLIENT_ROOT: z.preprocess(
      emptyToUndefined,
      z.string().min(1).optional(),
    ),
    TRACKER_URL: optionalHttpUrl,
    INCIDENTS_API_URL: optionalHttpUrl,
    FEATURE_FLAGS_MODE: z.preprocess(
      emptyToUndefined,
      FeatureFlagModeSchema.optional(),
    ),
  })
  .refine(
    (env) => env.PORT !== env.INTERNAL_PORT,
    "Use different public and internal ports",
  )
  .refine(
    (env) => env.EXPERIMENTS_MACHINE_TOKEN !== env.EXPERIMENTS_HUB_TOKEN,
    "Use different Toolkit and Hub credentials",
  )
  .parse(Bun.env);

const flagsEnabled =
  config.FEATURE_FLAGS_MODE !== undefined &&
  config.FEATURE_FLAGS_MODE !== "disabled";
if (flagsEnabled) {
  await initFeatureFlags({ environment: Bun.env });
}

const behavior = defineConfig({
  definition: {
    operatorLogins: {
      schema: flagValueSchema("experiments-operator-logins"),
      sources: ["flag", "env", "default"] as const,
      default: "shepherdjerred@gmail.com",
      names: {
        flag: "experiments-operator-logins",
        env: "EXPERIMENTS_OPERATOR_LOGINS",
      },
    },
  },
  sources: {
    env: createEnvSource(Bun.env),
    ...(flagsEnabled
      ? {
          flag: createFlagConfigSource({
            targetingKey: "experiments",
            kinds: {
              operatorLogins: flagValueKind("experiments-operator-logins"),
            },
          }),
        }
      : {}),
  },
  hooks: {
    onSourceError: () => {
      console.warn("Could not resolve experiments config source");
    },
  },
});

const rawOperatorLogins = await behavior.value("operatorLogins");
const operatorLogins = rawOperatorLogins
  .split(",")
  .map((login) => login.trim())
  .filter(Boolean);

const store = createPostgresExperimentStore(config.DATABASE_URL);
const human = createOperatorVerifier({
  ingressNamespace: "experiments",
  ingressName: "experiments-experiments-ingress-ingress",
  serviceName: "experiments",
  port: config.PORT,
  host: "experiments",
  identityDirectory: config.EXPERIMENTS_INGRESS_IDENTITY_DIR,
  operatorLogins,
  publicOrigin: config.EXPERIMENTS_PUBLIC_ORIGIN,
});
const internalServer = createInternalExperimentServer({
  store,
  hostname: config.HOST,
  port: config.INTERNAL_PORT,
  hubToken: config.EXPERIMENTS_HUB_TOKEN,
  operatorLogins,
  trackerUrl: config.TRACKER_URL,
  incidentsApiUrl: config.INCIDENTS_API_URL,
});
const publicServer = createPublicExperimentServer({
  store,
  hostname: config.HOST,
  port: config.PORT,
  machineToken: config.EXPERIMENTS_MACHINE_TOKEN,
  verifyOperator: human,
  trackerUrl: config.TRACKER_URL,
  incidentsApiUrl: config.INCIDENTS_API_URL,
  browserRoot:
    config.EXPERIMENTS_CLIENT_ROOT ??
    path.resolve(import.meta.dir, "../dist/client"),
  // The public listener owns the signals: it drains, then stops the internal
  // one and closes the database.
  onShutdown: async () => {
    await internalServer.stop();
    if (flagsEnabled) {
      await shutdownFeatureFlags();
    }
    await store.close();
  },
});
internalServer.start({ handleSignals: false });
publicServer.start();
