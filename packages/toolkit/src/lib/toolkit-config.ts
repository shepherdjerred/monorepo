import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { defineConfig } from "@shepherdjerred/config";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { DEFAULT_CACHE_TTL_SECONDS } from "#lib/credential-cache.ts";
import { createObservabilityHooks } from "@shepherdjerred/config/observability.ts";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";
import { createFileSource } from "@shepherdjerred/config/sources/file.ts";
import type { Environment } from "@shepherdjerred/config/sources/env.ts";

/**
 * Layered toolkit settings: `env -> ~/.toolkit/config.toml -> default`.
 *
 * Toolkit runs on a workstation, not in the cluster, so there is no flag
 * layer: the Flags evaluation client is cluster-internal and toolkit does not
 * carry `@shepherdjerred/feature-flags`.
 */
export const TOOLKIT_CONFIG_DEFINITION = {
  deliveryUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: "https://delivery.tailnet-1a49.ts.net",
  },
  trackerUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: "https://tracker.tailnet-1a49.ts.net",
  },
  agentsApiUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: "https://agents.tailnet-1a49.ts.net",
  },
  artifactsUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: "https://artifacts.tailnet-1a49.ts.net",
  },
  flagsUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: "https://flags.tailnet-1a49.ts.net",
  },
  trackerActorName: {
    schema: z.string().trim().min(1).max(200),
    sources: ["env", "file", "default"],
    default: "jerred",
  },
  /**
   * How long the installed toolkit binary serves a 1Password service-account
   * read from its Keychain cache before reading again. Zero disables it.
   */
  credentialCacheTtlSeconds: {
    schema: z.coerce.number().int().nonnegative(),
    sources: ["env", "file", "default"],
    default: DEFAULT_CACHE_TTL_SECONDS,
  },
  /** Base URL of Hub, which serves the ops snapshot. */
  opsDashboardUrl: {
    schema: z.url({ protocol: /^https?$/ }),
    sources: ["env", "file", "default"],
    default: APP_HOSTS.hub,
  },
  /**
   * Executable `toolkit incident wait`/`take --spawn` runs to open a commander
   * session: `<spawner> --request-env` with the herdr-new-worktree request in
   * `HERDR_WORKTREE_REQUEST`. Tests and demos point it at a fake.
   */
  incidentSpawner: {
    schema: z.string().trim().min(1),
    sources: ["env", "file", "default"],
    default: "herdr-new-worktree",
  },
  /**
   * Optional Herdr machine name for commander sessions spawned by
   * `toolkit incident wait`/`take --spawn` (`""` spawns locally).
   */
  incidentSpawnMachine: {
    schema: z.string().trim(),
    sources: ["env", "file", "default"],
    default: "",
    names: { env: "HERDR_INCIDENT_SPAWN_MACHINE" },
  },
} as const;

export function defaultToolkitConfigPath(home: string = os.homedir()): string {
  return path.join(home, ".toolkit/config.toml");
}

export type ToolkitConfigOptions = {
  /** Defaults to `Bun.env`. */
  readonly environment?: Environment;
  /** Defaults to `~/.toolkit/config.toml`; a missing file is absent. */
  readonly configPath?: string;
};

export async function loadToolkitConfig(options: ToolkitConfigOptions = {}) {
  return defineConfig({
    definition: TOOLKIT_CONFIG_DEFINITION,
    sources: {
      env: createEnvSource(options.environment ?? Bun.env),
      file: await createFileSource({
        path: options.configPath ?? defaultToolkitConfigPath(),
      }),
    },
    hooks: createObservabilityHooks({
      log: (message) => {
        console.warn(`[config] ${message}`);
      },
    }),
  });
}

export type ToolkitConfig = Awaited<ReturnType<typeof loadToolkitConfig>>;
