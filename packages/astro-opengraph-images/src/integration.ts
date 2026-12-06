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

export function astroOpenGraphImages({
  options,
  render,
  filter,
  pathFilter,
}: IntegrationInput): AstroIntegration {
  const optionsWithDefaults: IntegrationOptions = { ...defaults, ...options };
  let base = "/";

  return {
    name: "astro-opengraph-images",
    hooks: {
      "astro:config:done": ({ config }) => {
        base = config.base;
      },
      "astro:build:done": async (entry: AstroBuildDoneHookInput) => {
        return buildDoneHook({
          ...entry,
          base,
          options: optionsWithDefaults,
          render,
          filter,
          pathFilter,
        });
      },
    },
  };
}
