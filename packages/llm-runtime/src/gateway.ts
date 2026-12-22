import type { GatewayCredentials } from "./types.ts";

export const LLM_CALLER_HEADER = "X-LLM-Caller";
const LLM_HOST_HEADER = "X-LLM-Host";

export type ResolvedGatewayConfig = {
  readonly url: string;
  readonly apiKey: string;
  readonly caller?: string | undefined;
  readonly host?: string | undefined;
};

export function normalizeGatewayUrl(url: string): string {
  return url.trim().replace(/\/+$/u, "");
}

export function resolveGatewayOrThrow(
  gateway: GatewayCredentials | undefined,
  createError: (message: string) => Error,
): ResolvedGatewayConfig | undefined {
  if (gateway === undefined) return undefined;
  const url = normalizeGatewayUrl(gateway.url);
  const apiKey = gateway.apiKey.trim();
  if (url === "" || apiKey === "") {
    throw createError(
      "LLM gateway credentials require non-empty url and apiKey",
    );
  }
  const caller = gateway.caller?.trim();
  const host = gateway.host?.trim();
  return {
    url,
    apiKey,
    ...(caller === undefined || caller === "" ? {} : { caller }),
    ...(host === undefined || host === "" ? {} : { host }),
  };
}

export function resolveGatewayConfig(
  gateway: GatewayCredentials | undefined,
): ResolvedGatewayConfig | undefined {
  return resolveGatewayOrThrow(gateway, (message) => new Error(message));
}

/** `X-LLM-Caller` and `X-LLM-Host` for whichever attribution the gateway config carries. */
export function gatewayAttributionHeaders(
  gateway: Pick<ResolvedGatewayConfig, "caller" | "host"> | undefined,
): Record<string, string> {
  return {
    ...(gateway?.caller === undefined
      ? {}
      : { [LLM_CALLER_HEADER]: gateway.caller }),
    ...(gateway?.host === undefined ? {} : { [LLM_HOST_HEADER]: gateway.host }),
  };
}
