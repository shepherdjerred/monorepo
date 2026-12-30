import {
  HaApiError,
  HaAuthError,
  HaNotFoundError,
  HomeAssistantRestClient,
} from "@shepherdjerred/home-assistant";
import { resolveCredentialValues } from "#lib/credentials.ts";

export const DEFAULT_HA_URL = "https://homeassistant.tailnet-1a49.ts.net";

export type HaConnectionOptions = {
  readonly url?: string | undefined;
  readonly token?: string | undefined;
};

async function resolveHaToken(
  options: HaConnectionOptions,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const fromFlag = options.token?.trim();
  if (fromFlag !== undefined && fromFlag.length > 0) return fromFlag;

  const fromEnv = (env["HA_TOKEN"] ?? env["HOMEASSISTANT_TOKEN"])?.trim();
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv;

  const values = await resolveCredentialValues(["HA_TOKEN"]);
  const brokered = values["HA_TOKEN"]?.trim() ?? "";
  if (brokered.length === 0) {
    throw new Error(
      "Could not resolve Home Assistant token. Set HA_TOKEN, pass --token, or enroll the 1Password service account.",
    );
  }
  return brokered;
}

export function resolveHaBaseUrl(
  options: HaConnectionOptions,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string {
  const raw =
    options.url?.trim() ??
    env["HA_URL"]?.trim() ??
    env["HOMEASSISTANT_URL"]?.trim() ??
    DEFAULT_HA_URL;
  return raw.length > 0 ? raw : DEFAULT_HA_URL;
}

export async function createHaClient(
  options: HaConnectionOptions = {},
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<HomeAssistantRestClient> {
  const baseUrl = resolveHaBaseUrl(options, env);
  const token = await resolveHaToken(options, env);
  return new HomeAssistantRestClient({ baseUrl, token });
}

export function describeHaError(error: unknown, baseUrl?: string): string {
  if (error instanceof HaAuthError) {
    return `authentication failed (HTTP ${String(error.status)}) against ${baseUrl ?? "Home Assistant"}. Check HA_TOKEN or run \`toolkit credentials flush HA_TOKEN\`.`;
  }
  if (error instanceof HaNotFoundError) {
    return error.message;
  }
  if (error instanceof HaApiError) {
    const detail = error.body.trim();
    return detail.length > 0
      ? `${error.message} — ${detail.slice(0, 300)}`
      : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
