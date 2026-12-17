import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resolveCredentialValues } from "#lib/credentials.ts";
import {
  loadToolkitConfig,
  type ToolkitConfigOptions,
} from "#lib/toolkit-config.ts";
import {
  loadSnapshots,
  UsageSnapshotSchema,
  type UsageSnapshot,
} from "./cache.ts";
import { BrimServiceUnavailableError, loadStaleQuotaCache } from "./errors.ts";
import {
  loadGatewayRankingSnapshots,
  resolveLlmGatewayUrl,
} from "./gateway.ts";
import { writePrivateFile } from "./sync/manifest.ts";

export const DEFAULT_BRIM_SERVICE_URL = "https://agents.tailnet-1a49.ts.net";

const QuotaResponseSchema = z.object({
  version: z.literal(1),
  snapshots: z.array(UsageSnapshotSchema),
});

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * Resolves the Brim/Agents service base URL, preferring:
 * `AGENTS_API_URL` ?? `BRIM_API_URL` ?? config `brimServiceUrl` ?? `"https://agents.tailnet-1a49.ts.net"`.
 */
export async function resolveBrimServiceUrl(
  options: ToolkitConfigOptions = {},
): Promise<string> {
  const env = options.environment ?? Bun.env;
  const fromAgents = nonEmpty(env["AGENTS_API_URL"]);
  if (fromAgents !== undefined) return fromAgents;
  const fromBrim = nonEmpty(env["BRIM_API_URL"]);
  if (fromBrim !== undefined) return fromBrim;
  const config = await loadToolkitConfig(options);
  const configured = await config.value("brimServiceUrl");
  return configured ?? config.value("agentsApiUrl");
}

async function resolveBrimDeviceToken(): Promise<string | undefined> {
  const ambient =
    nonEmpty(Bun.env["AGENTS_DEVICE_TOKEN"]) ??
    nonEmpty(Bun.env["BRIM_DEVICE_TOKEN"]);
  if (ambient !== undefined) return ambient;
  for (const name of ["AGENTS_DEVICE_TOKEN", "BRIM_DEVICE_TOKEN"] as const) {
    try {
      const resolved = await resolveCredentialValues([name]);
      const value = nonEmpty(resolved[name]);
      if (value !== undefined) return value;
    } catch {
      // Try next credential name.
    }
  }
  return undefined;
}

export async function brimServiceRequest(
  route: string,
  options: RequestInit = {},
) {
  const url = await resolveBrimServiceUrl();
  const token = await resolveBrimDeviceToken();
  if (token === undefined) {
    throw new Error("Missing Brim/Agents device credential");
  }
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(new URL(route, url), {
      ...options,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
  } catch (error: unknown) {
    throw new BrimServiceUnavailableError("Brim service could not be reached", {
      cause: error,
    });
  }
  if (response.status >= 500)
    throw new BrimServiceUnavailableError(
      `Brim service returned ${String(response.status)}`,
    );
  return response;
}

function applySharedProviders(
  snapshots: readonly UsageSnapshot[],
  sharedProviders: readonly string[],
): UsageSnapshot[] {
  const shared = new Set(sharedProviders);
  return snapshots.map((snapshot) =>
    shared.has(snapshot.provider) ||
    (snapshot.freshness !== undefined && "stale" in snapshot.freshness)
      ? snapshot
      : {
          ...snapshot,
          freshness: {
            stale: {
              reason: "subscription account is not verified on this device",
            },
          },
        },
  );
}

export async function loadBrimRankingSnapshots(
  cachePath: string,
  useLocalFile: boolean,
  options: ToolkitConfigOptions = {},
): Promise<UsageSnapshot[]> {
  if (useLocalFile) return loadSnapshots(cachePath);
  const config = await loadToolkitConfig(options);
  if (resolveLlmGatewayUrl(options) !== undefined) {
    const snapshots = await loadGatewayRankingSnapshots(
      options.environment === undefined
        ? {}
        : { environment: options.environment },
    );
    const sharedProviders = await config.value("brimServiceSharedProviders");
    return sharedProviders.length > 0
      ? applySharedProviders(snapshots, sharedProviders)
      : snapshots;
  }
  const env = options.environment ?? Bun.env;
  const explicitService =
    nonEmpty(env["AGENTS_API_URL"]) !== undefined ||
    nonEmpty(env["BRIM_API_URL"]) !== undefined ||
    (await config.value("brimServiceUrl")) !== null;
  if (!explicitService) {
    return loadSnapshots(cachePath);
  }

  const cache = path.join(
    os.homedir(),
    ".toolkit",
    "brim-service",
    "quotas.json",
  );
  let snapshots;
  try {
    const response = await brimServiceRequest("/v1/quotas");
    if (!response.ok)
      throw new Error(`Brim quota request failed (${String(response.status)})`);
    const reading = QuotaResponseSchema.parse(await response.json());
    snapshots = reading.snapshots;
    await writePrivateFile(cache, JSON.stringify(snapshots));
  } catch (error: unknown) {
    if (!(error instanceof BrimServiceUnavailableError)) throw error;
    snapshots = await loadStaleQuotaCache(cache, error);
  }
  return applySharedProviders(
    snapshots,
    await config.value("brimServiceSharedProviders"),
  );
}
