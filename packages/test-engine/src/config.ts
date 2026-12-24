import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { z } from "zod";

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const DATABASE_URL_REQUIRED_MESSAGE =
  "DATABASE_URL is required: test-engine stores runs in PostgreSQL (use `bun run dev:fixture` for the in-memory console)";

export const INGEST_TOKEN_REQUIRED_MESSAGE =
  "TEST_ENGINE_INGEST_TOKEN is required: test-engine never accepts unauthenticated results (use `bun run dev:fixture` for the in-memory console)";

const BootstrapSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(7420),
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z.string({ error: DATABASE_URL_REQUIRED_MESSAGE }).min(1),
  ),
  TEST_ENGINE_INGEST_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string({ error: INGEST_TOKEN_REQUIRED_MESSAGE }).min(1),
  ),
  FEATURE_FLAGS_MODE: z
    .enum(["disabled", "flags", "static"])
    .default("disabled"),
});

export type TestEngineBootstrap = z.infer<typeof BootstrapSchema>;

export function loadTestEngineBootstrap(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): TestEngineBootstrap {
  return BootstrapSchema.parse(env);
}

export async function initTestEngineBehavior(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  const bootstrap = loadTestEngineBootstrap(env);
  const flagsActive = bootstrap.FEATURE_FLAGS_MODE !== "disabled";
  if (flagsActive) {
    await initFeatureFlags({ environment: env });
  }
  const behavior = defineConfig({
    definition: {
      ingestEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: true,
        names: { flag: "test-engine-ingest-enabled" },
      },
    },
    sources: flagsActive
      ? {
          flag: createFlagConfigSource({
            targetingKey: "test-engine",
            kinds: { ingestEnabled: "boolean" },
          }),
        }
      : {},
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve test-engine flag source");
      },
    },
  });
  return {
    bootstrap,
    behavior,
    shutdown: async () => {
      if (flagsActive) await shutdownFeatureFlags();
    },
  };
}
