import type { AstroIntegration } from "astro";
import type {
  AstroBuildDoneHookInput,
  IntegrationDefaults,
  IntegrationInput,
  IntegrationOptions,
} from "./types.ts";
import { buildDoneHook } from "./hook.ts";

const defaults: IntegrationDefaults = {
  width: 1200,
  height: 630,
  verbose: false,
};

export function astroOpenGraphImages(
  input: IntegrationInput,
): AstroIntegration {
  const optionsWithDefaults: IntegrationOptions = {
    ...defaults,
    ...input.options,
  };
  let base = "/";

  return {
    name: "astro-opengraph-images",
    hooks: {
      "astro:config:done": ({ config }) => {
        base = config.base;
      },
      "astro:build:done": async (entry: AstroBuildDoneHookInput) => {
        return buildDoneHook({
          ...input,
          ...entry,
          base,
          options: optionsWithDefaults,
        });
      },
    },
  };
}
