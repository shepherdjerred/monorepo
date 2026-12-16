import type { FetchLike } from "@shepherdjerred/agent-identity/client";
import {
  resolveCredentialValues,
  type CredentialDeps,
} from "#lib/credentials.ts";
import {
  loadToolkitConfig,
  type ToolkitConfigOptions,
} from "#lib/toolkit-config.ts";
import { AgentsClient } from "#lib/agent/client.ts";

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export type ResolveAgentsClientOptions = ToolkitConfigOptions & {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly timeoutMs?: number | null | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly resolveBrokerToken?: boolean | undefined;
  readonly credentialDeps?: CredentialDeps | undefined;
};

export async function resolveAgentsClientConfig(
  options: ResolveAgentsClientOptions = {},
): Promise<{ readonly baseUrl: string; readonly token: string | undefined }> {
  const env = options.environment ?? Bun.env;
  const config = await loadToolkitConfig(options);
  const baseUrl =
    nonEmpty(options.baseUrl) ??
    nonEmpty(env["AGENTS_API_URL"]) ??
    (await config.value("agentsApiUrl"));

  let token =
    nonEmpty(options.token) ??
    nonEmpty(env["AGENTS_DEVICE_TOKEN"]) ??
    nonEmpty(env["BRIM_DEVICE_TOKEN"]);

  if (token === undefined && options.resolveBrokerToken !== false) {
    for (const name of ["AGENTS_DEVICE_TOKEN", "BRIM_DEVICE_TOKEN"] as const) {
      try {
        const resolved = await resolveCredentialValues(
          [name],
          options.credentialDeps,
        );
        const candidate = nonEmpty(resolved[name]);
        if (candidate !== undefined) {
          token = candidate;
          break;
        }
      } catch {
        // Optional credential: tailnet human sessions authenticate via Tailscale headers.
      }
    }
  }
  return { baseUrl, token };
}

export async function createAgentsClient(
  options: ResolveAgentsClientOptions = {},
): Promise<AgentsClient> {
  const resolved = await resolveAgentsClientConfig(options);
  return new AgentsClient({
    baseUrl: resolved.baseUrl,
    token: resolved.token,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
  });
}
