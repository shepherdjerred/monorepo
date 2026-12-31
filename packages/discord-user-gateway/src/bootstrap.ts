import {
  buildClientProperties,
  resolveLiveClientBuildNumber,
  type DiscordClientProfileName,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import type { GatewayFetchLike, GatewaySocketLike } from "./protocol.ts";

export function createNativeWebSocket(
  url: string,
  headers?: Readonly<Record<string, string>>,
): GatewaySocketLike {
  if (headers === undefined) {
    return new WebSocket(url);
  }
  return new WebSocket(url, { headers: { ...headers } });
}

export async function resolveLoginBootstrap(params: {
  readonly explicitGatewayUrl: string | undefined;
  readonly fallbackGatewayUrl: string;
  readonly profile: DiscordClientProfileName | undefined;
  readonly explicitProperties: DiscordClientProperties | undefined;
  readonly fetchImpl: GatewayFetchLike | undefined;
  readonly resolveBuildNumber: (() => Promise<number>) | undefined;
  readonly onError: (error: Error) => void;
}): Promise<{
  readonly ok: true;
  readonly properties: DiscordClientProperties;
  readonly gatewayUrl: string;
}> {
  const properties =
    params.explicitProperties ??
    buildClientProperties(
      params.resolveBuildNumber === undefined
        ? await resolveLiveClientBuildNumber({
            ...(params.fetchImpl === undefined
              ? {}
              : { fetchImpl: params.fetchImpl }),
            onFallback: params.onError,
          })
        : await params.resolveBuildNumber(),
      params.profile === undefined ? undefined : { profile: params.profile },
    );

  // Real Discord Web never calls authenticated `GET /api/v9/gateway` before
  // connecting — it opens `wss://gateway.discord.gg` directly.
  return {
    ok: true,
    properties,
    gatewayUrl: params.explicitGatewayUrl ?? params.fallbackGatewayUrl,
  };
}
