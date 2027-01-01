import { validatePublicUrl } from "@shepherdjerred/errors-config/ssrf";
import type { z } from "zod";
import type { FetchLike } from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
  ConnectorRateLimitError,
  parseWithDriftGuard,
} from "@shepherdjerred/finance/connectors/ports/types.ts";

export function assertSafeHttpsUrl(params: {
  readonly rawUrl: string;
  readonly adapterKey: string;
  readonly endpoint: string;
}): URL {
  const { rawUrl, adapterKey, endpoint } = params;
  try {
    return validatePublicUrl(rawUrl, {
      allowedProtocols: ["https:"],
      allowCredentials: true,
      allowNonDefaultPorts: true,
    });
  } catch (error) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: error instanceof Error ? error.message : "Invalid connector URL",
    });
  }
}

export function parseRetryAfterSeconds(
  header: string | null,
): number | undefined {
  if (header === null || header.trim() === "") {
    return undefined;
  }
  const asSeconds = Number(header.trim());
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.ceil(asSeconds);
  }
  const asDate = Date.parse(header);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, Math.ceil((asDate - Date.now()) / 1000));
  }
  return undefined;
}

export async function fetchAndParseJson<T>(params: {
  readonly fetchImpl: FetchLike;
  readonly url: string;
  readonly init?: RequestInit | undefined;
  readonly schema: z.ZodType<T>;
  readonly adapterKey: string;
  readonly endpoint: string;
}): Promise<T> {
  const response = await params.fetchImpl(params.url, params.init);

  if (response.status === 401 || response.status === 403) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Authentication rejected with HTTP ${String(response.status)}`,
    });
  }

  if (response.status === 429) {
    throw new ConnectorRateLimitError("rate_limited", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      retryAfterSeconds: parseRetryAfterSeconds(
        response.headers.get("retry-after"),
      ),
      message: "Upstream API rate limit exceeded (HTTP 429)",
    });
  }

  if (!response.ok) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Unexpected HTTP ${String(response.status)} from upstream endpoint`,
    });
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch (error: unknown) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: params.adapterKey,
      endpoint: params.endpoint,
      httpStatus: response.status,
      message: `Failed to parse upstream JSON response: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  return parseWithDriftGuard(params.schema, rawJson, {
    adapterKey: params.adapterKey,
    endpoint: params.endpoint,
  });
}
