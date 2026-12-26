import { defineConfig } from "@shepherdjerred/config";
import type { ConfigSource } from "@shepherdjerred/config/source.ts";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import type { IdpiBlockMode } from "#contract/schemas.ts";

export type ClusterRuntimeSettings = {
  readonly idpiMode: IdpiBlockMode;
  readonly useXvfbForStealth: boolean;
  readonly maxEphemeralContexts: number;
  readonly maxPersistentBrowsers: number;
  readonly failureReportsEnabled: boolean;
};

export function createClusterBehaviorConfig(options?: {
  readonly stage?: string;
  readonly disabled?: boolean;
  readonly flagSource?: ConfigSource;
}) {
  const stage = options?.stage ?? "production";
  const flagEnvironment =
    stage === "production" || stage === "prod" ? "prod" : "beta";
  const disabled = options?.disabled ?? false;

  const flagSource =
    options?.flagSource ??
    (disabled
      ? undefined
      : createFlagConfigSource({
          targetingKey: "browser",
          attributes: { stage },
          kinds: {
            idpiMode: flagValueKind("browser-idpi-block-mode"),
            useXvfbForStealth: "boolean",
            failureReportsEnabled: "boolean",
            maxEphemeralContexts: flagValueKind(
              "browser-pool-max-ephemeral-contexts",
            ),
            maxPersistentBrowsers: flagValueKind(
              "browser-pool-max-persistent-browsers",
            ),
          },
        }));

  return defineConfig({
    definition: {
      idpiMode: {
        schema: flagValueSchema("browser-idpi-block-mode"),
        sources: ["flag", "default"],
        default: "untrusted-external",
        names: { flag: "browser-idpi-block-mode" },
      },
      useXvfbForStealth: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "browser-stealth-xvfb-enabled",
          flagEnvironment,
        ),
        names: { flag: "browser-stealth-xvfb-enabled" },
      },
      failureReportsEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "browser-failure-reports-enabled",
          flagEnvironment,
        ),
        names: { flag: "browser-failure-reports-enabled" },
      },
      maxEphemeralContexts: {
        schema: flagValueSchema("browser-pool-max-ephemeral-contexts"),
        sources: ["flag", "default"],
        default: 16,
        names: { flag: "browser-pool-max-ephemeral-contexts" },
      },
      maxPersistentBrowsers: {
        schema: flagValueSchema("browser-pool-max-persistent-browsers"),
        sources: ["flag", "default"],
        // Promotion leaves up to six signed-in profiles open until they idle
        // out; Streambot and subtitles each need one more.
        default: 8,
        names: { flag: "browser-pool-max-persistent-browsers" },
      },
    },
    sources: flagSource === undefined ? {} : { flag: flagSource },
    hooks: {
      onSourceError: (key, source, message) => {
        console.warn(
          JSON.stringify({
            message: "browser_config_source_error",
            key,
            source,
            error: message,
          }),
        );
      },
    },
  });
}

export async function readClusterRuntimeSettings(options?: {
  readonly stage?: string;
  readonly disabled?: boolean;
  readonly flagSource?: ConfigSource;
}): Promise<ClusterRuntimeSettings> {
  const cfg = createClusterBehaviorConfig(options);
  const [
    idpiMode,
    useXvfbForStealth,
    maxEphemeralContexts,
    maxPersistentBrowsers,
    failureReportsEnabled,
  ] = await Promise.all([
    cfg.get("idpiMode"),
    cfg.get("useXvfbForStealth"),
    cfg.get("maxEphemeralContexts"),
    cfg.get("maxPersistentBrowsers"),
    cfg.get("failureReportsEnabled"),
  ]);
  return {
    idpiMode: idpiMode.value,
    useXvfbForStealth: useXvfbForStealth.value,
    maxEphemeralContexts: maxEphemeralContexts.value,
    maxPersistentBrowsers: maxPersistentBrowsers.value,
    failureReportsEnabled: failureReportsEnabled.value,
  };
}
