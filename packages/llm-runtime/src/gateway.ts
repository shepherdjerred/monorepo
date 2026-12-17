import type { GatewayCredentials } from "./types.ts";

export const LLM_CALLER_HEADER = "X-LLM-Caller";

export type ResolvedGatewayConfig = {
  readonly url: string;
  readonly apiKey: string;
  readonly caller?: string | undefined;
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
  return {
    url,
    apiKey,
    ...(caller === undefined || caller === "" ? {} : { caller }),
  };
}

export function resolveGatewayConfig(
  gateway: GatewayCredentials | undefined,
): ResolvedGatewayConfig | undefined {
  return resolveGatewayOrThrow(gateway, (message) => new Error(message));
}

export function gatewayCallerHeaders(
  caller: string | undefined,
): Record<string, string> | undefined {
  return caller === undefined ? undefined : { [LLM_CALLER_HEADER]: caller };
}
