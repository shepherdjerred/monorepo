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

const BootstrapSchema = z.object({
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
