import {
  buildClientProperties,
  resolveLiveClientBuildNumber,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import type { GatewayFetchLike, GatewaySocketLike } from "./protocol.ts";
import { DiscordRestError, fetchGatewayUrl } from "./rest.ts";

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
  readonly token: string;
  readonly explicitGatewayUrl: string | undefined;
  readonly fallbackGatewayUrl: string;
  readonly apiBaseUrl: string;
  readonly fetchImpl: GatewayFetchLike | undefined;
  readonly resolveBuildNumber: (() => Promise<number>) | undefined;
  readonly onError: (error: Error) => void;
}): Promise<
  | {
      readonly ok: true;
      readonly properties: DiscordClientProperties;
      readonly gatewayUrl: string;
    }
  | { readonly ok: false; readonly status: 401 }
> {
  const buildNumber =
    params.resolveBuildNumber === undefined
      ? await resolveLiveClientBuildNumber({
          ...(params.fetchImpl === undefined
            ? {}
            : { fetchImpl: params.fetchImpl }),
          onFallback: params.onError,
        })
      : await params.resolveBuildNumber();

  const properties = buildClientProperties(buildNumber);

  if (params.explicitGatewayUrl !== undefined) {
    return { ok: true, properties, gatewayUrl: params.fallbackGatewayUrl };
  }

  try {
    const gatewayUrl = await fetchGatewayUrl({
      token: params.token,
      properties,
      apiBaseUrl: params.apiBaseUrl,
      ...(params.fetchImpl === undefined
        ? {}
        : { fetchImpl: params.fetchImpl }),
    });
    return { ok: true, properties, gatewayUrl };
  } catch (error) {
    if (error instanceof DiscordRestError && error.status === 401) {
      return { ok: false, status: 401 };
    }
    params.onError(
      error instanceof Error
        ? error
        : new Error("Failed to resolve Discord gateway URL", { cause: error }),
    );
    return { ok: true, properties, gatewayUrl: params.fallbackGatewayUrl };
  }
}
