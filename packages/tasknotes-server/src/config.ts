import { defineConfig } from "@shepherdjerred/config";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

export const DATABASE_URL_REQUIRED_MESSAGE =
  "DATABASE_URL is required unless started with --fixture";

const BootstrapSchema = z.object({
  DATABASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  AUTH_TOKEN: z.string().default(""),
  HOST: z.preprocess(emptyToUndefined, z.string().min(1).default("127.0.0.1")),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyToUndefined,
    FeatureFlagModeSchema.optional(),
  ),
});

const parsedBootstrap = BootstrapSchema.parse(Bun.env);

export const config = {
  authToken: parsedBootstrap.AUTH_TOKEN,
  host: parsedBootstrap.HOST,
  port: parsedBootstrap.PORT,
  featureFlagsMode: parsedBootstrap.FEATURE_FLAGS_MODE,
};

export type StoreSelection =
  | { readonly kind: "fixture" }
  | { readonly kind: "database"; readonly databaseUrl: string };

/**
 * Production starts on PostgreSQL. The in-memory twin loses every write on
 * restart, so it is only selected by an explicit `--fixture` argument.
 */
export function selectStore(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
): StoreSelection {
  if (argv.includes("--fixture")) {
    return { kind: "fixture" };
  }
  const { DATABASE_URL: databaseUrl } = BootstrapSchema.parse(env);
  if (databaseUrl === undefined) {
    throw new Error(DATABASE_URL_REQUIRED_MESSAGE);
  }
  return { kind: "database", databaseUrl };
}

export async function initTaskNotesBehavior(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  const bootstrap = BootstrapSchema.parse(env);
  const flagsEnabled =
    bootstrap.FEATURE_FLAGS_MODE !== undefined &&
    bootstrap.FEATURE_FLAGS_MODE !== "disabled";
  if (flagsEnabled) {
    await initFeatureFlags({ environment: env });
  }
  const behavior = defineConfig({
    definition: {
      voiceNotesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"] as const,
        default: true,
        names: { flag: "tasknotes-voice-notes-enabled" },
      },
    },
    sources: flagsEnabled
      ? {
          flag: createFlagConfigSource({
            targetingKey: "tasknotes-server",
            kinds: { voiceNotesEnabled: "boolean" },
          }),
        }
      : {},
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve tasknotes-server flag source");
      },
    },
  });
  return {
    behavior,
    shutdown: async () => {
      if (flagsEnabled) await shutdownFeatureFlags();
    },
  };
}
