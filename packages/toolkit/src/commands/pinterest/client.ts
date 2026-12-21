import { readFile } from "node:fs/promises";
import { z } from "zod";
import { resolveCredentials } from "#lib/credentials.ts";
import {
  DEFAULT_PINTEREST_AD_ACCOUNT_ID,
  redactPinterestSecrets,
  type PinterestAuthCredentials,
} from "@shepherdjerred/ops-clients/pinterest/auth.ts";
import { PinterestClient } from "@shepherdjerred/ops-clients/pinterest/client.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { PinterestJsonObject } from "@shepherdjerred/ops-clients/pinterest/schemas.ts";

export type PinterestBaseOptions = {
  readonly accountId?: string | undefined;
  readonly sandbox?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly client?: PinterestClient | undefined;
  readonly fetchImpl?: Fetch | undefined;
};

export function resolveAccountId(explicit?: string): string {
  const candidate =
    explicit ??
    Bun.env["PINTEREST_AD_ACCOUNT_ID"] ??
    DEFAULT_PINTEREST_AD_ACCOUNT_ID;
  const trimmed = candidate.trim();
  if (trimmed.length === 0) {
    throw new Error("Pinterest ad account ID cannot be empty.");
  }
  return trimmed;
}

export function collectPinterestEnvSecrets(): string[] {
  const values: string[] = [];
  for (const key of [
    "PINTEREST_CLIENT_SECRET",
    "PINTEREST_REFRESH_TOKEN",
    "PINTEREST_ACCESS_TOKEN",
  ]) {
    const value = Bun.env[key];
    if (value !== undefined && value.length > 0) {
      values.push(value);
    }
  }
  return values;
}

export function sanitizePinterestError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactPinterestSecrets(raw, collectPinterestEnvSecrets());
}

export async function resolvePinterestAppCredentials(): Promise<{
  readonly clientId: string;
  readonly clientSecret: string;
}> {
  await resolveCredentials(["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"]);
  const clientId = Bun.env["PINTEREST_CLIENT_ID"]?.trim();
  const clientSecret = Bun.env["PINTEREST_CLIENT_SECRET"]?.trim();
  if (
    clientId === undefined ||
    clientSecret === undefined ||
    clientId.length === 0 ||
    clientSecret.length === 0
  ) {
    throw new Error(
      "PINTEREST_CLIENT_ID and PINTEREST_CLIENT_SECRET are required. Store them in 1Password Homelab item 'pinterest-ads-api' or set them in the environment.",
    );
  }
  return { clientId, clientSecret };
}

async function tryResolveOptionalEnv(
  name: string,
): Promise<string | undefined> {
  const existing = Bun.env[name]?.trim();
  if (existing !== undefined && existing.length > 0) {
    return existing;
  }
  try {
    await resolveCredentials([name]);
  } catch {
    return undefined;
  }
  const resolved = Bun.env[name]?.trim();
  return resolved !== undefined && resolved.length > 0 ? resolved : undefined;
}

export async function getPinterestClient(
  options: PinterestBaseOptions & {
    readonly requireRefreshToken?: boolean | undefined;
  } = {},
): Promise<PinterestClient> {
  if (options.client !== undefined) {
    return options.client;
  }

  const clientId = await tryResolveOptionalEnv("PINTEREST_CLIENT_ID");
  const clientSecret = await tryResolveOptionalEnv("PINTEREST_CLIENT_SECRET");
  const refreshToken = await tryResolveOptionalEnv("PINTEREST_REFRESH_TOKEN");

  let credentials: PinterestAuthCredentials | undefined;
  if (
    clientId !== undefined &&
    clientSecret !== undefined &&
    refreshToken !== undefined
  ) {
    credentials = {
      mode: "refresh_token",
      clientId,
      clientSecret,
      refreshToken,
    };
  } else {
    const accessToken = await tryResolveOptionalEnv("PINTEREST_ACCESS_TOKEN");
    if (accessToken !== undefined) {
      credentials = { mode: "access_token", accessToken };
    } else if (
      clientId !== undefined &&
      clientSecret !== undefined &&
      options.requireRefreshToken !== true
    ) {
      credentials = {
        mode: "client_credentials",
        clientId,
        clientSecret,
        scope: "ads:read",
      };
    }
  }

  if (credentials === undefined) {
    throw new Error(
      options.requireRefreshToken === true
        ? "Pinterest OAuth credentials are required. Store PINTEREST_ACCESS_TOKEN or run `toolkit pinterest auth --save-op` once Trial access is approved."
        : "Pinterest credentials not found. Store PINTEREST_ACCESS_TOKEN (Production Limited portal token) or PINTEREST_CLIENT_ID + PINTEREST_CLIENT_SECRET (+ PINTEREST_REFRESH_TOKEN) in 1Password Homelab item 'pinterest-ads-api'.",
    );
  }

  return new PinterestClient({
    credentials,
    sandbox: options.sandbox,
    apiBase: Bun.env["PINTEREST_API_BASE"],
    fetchImpl: options.fetchImpl,
  });
}

const JsonObjectSchema = z.record(z.string(), z.unknown());
const JsonPayloadSchema = z.union([
  JsonObjectSchema,
  z.array(JsonObjectSchema),
]);

async function readRawJsonInput(
  file?: string,
  inputJson?: string,
): Promise<unknown> {
  if (file !== undefined && inputJson !== undefined) {
    throw new Error("Pass either --file or --input-json, not both.");
  }
  const raw =
    file === "-"
      ? await Bun.stdin.text()
      : file === undefined
        ? inputJson
        : await readFile(file, "utf8");
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error("Expected JSON input via --file <path> or --input-json.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Input is not valid JSON.");
  }
}

export async function parseJsonObjectInput(
  file?: string,
  inputJson?: string,
): Promise<PinterestJsonObject> {
  const raw = await readRawJsonInput(file, inputJson);
  return JsonObjectSchema.parse(raw);
}

export async function parseJsonArrayOrObjectInput(
  file?: string,
  inputJson?: string,
): Promise<PinterestJsonObject[]> {
  const raw = await readRawJsonInput(file, inputJson);
  const parsed = JsonPayloadSchema.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}
