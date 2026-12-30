import { z } from "zod";
import {
  DEFAULT_CLIENT_BUILD_NUMBER,
  buildClientProperties,
  buildDiscordRestHeaders,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import {
  DISCORD_API_BASE_URL,
  buildResumeUrl,
  type GatewayFetchLike,
} from "./protocol.ts";

const RateLimitBodySchema = z.object({
  retry_after: z.number().nonnegative().optional(),
  global: z.boolean().optional(),
});

const GatewayUrlResponseSchema = z.object({
  url: z.url(),
});

export class DiscordRestError extends Error {
  readonly status: number;
  readonly responseBody: string;

  constructor(params: {
    readonly message: string;
    readonly status: number;
    readonly responseBody: string;
  }) {
    super(params.message);
    this.name = "DiscordRestError";
    this.status = params.status;
    this.responseBody = params.responseBody;
  }
}

export class DiscordRateLimitError extends DiscordRestError {
  readonly timeout: number;
  readonly limit: number;
  readonly method: string;
  readonly path: string;
  readonly route: string;
  readonly global: boolean;

  constructor(params: {
    readonly message: string;
    readonly responseBody: string;
    readonly timeout: number;
    readonly limit: number;
    readonly method: string;
    readonly path: string;
    readonly route: string;
    readonly global: boolean;
  }) {
    super({
      message: params.message,
      status: 429,
      responseBody: params.responseBody,
    });
    this.name = "DiscordRateLimitError";
    this.timeout = params.timeout;
    this.limit = params.limit;
    this.method = params.method;
    this.path = params.path;
    this.route = params.route;
    this.global = params.global;
  }
}

export type DiscordRestRequestParams = {
  readonly path: string;
  readonly method?: string;
  readonly token?: string;
  readonly body?: unknown;
  readonly properties?: DiscordClientProperties;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
  readonly route?: string;
};

function parseRetryAfterMs(
  response: Response,
  responseBody: string,
): {
  readonly timeout: number;
  readonly global: boolean;
  readonly limit: number;
} {
  let bodyRetrySeconds: number | undefined;
  let global = response.headers.get("x-ratelimit-global") === "true";
  try {
    const parsed = RateLimitBodySchema.safeParse(JSON.parse(responseBody));
    if (parsed.success) {
      bodyRetrySeconds = parsed.data.retry_after;
      if (parsed.data.global !== undefined) {
        global = parsed.data.global;
      }
    }
  } catch {
    // Non-JSON 429 body; fall back to Retry-After header.
  }

  const headerRetry = response.headers.get("retry-after");
  const headerSeconds =
    headerRetry === null ? Number.NaN : Number.parseFloat(headerRetry);
  const seconds =
    bodyRetrySeconds ??
    (Number.isFinite(headerSeconds) && headerSeconds >= 0 ? headerSeconds : 1);

  const headerLimit = response.headers.get("x-ratelimit-limit");
  const parsedLimit =
    headerLimit === null ? Number.NaN : Number.parseInt(headerLimit, 10);

  return {
    timeout: Math.ceil(seconds * 1000),
    global,
    limit: Number.isInteger(parsedLimit) && parsedLimit >= 0 ? parsedLimit : 0,
  };
}

export async function discordRestRequest(
  params: DiscordRestRequestParams,
): Promise<unknown> {
  const baseUrl = (params.apiBaseUrl ?? DISCORD_API_BASE_URL).replace(
    /\/+$/,
    "",
  );
  const normalizedPath = params.path.startsWith("/")
    ? params.path
    : `/${params.path}`;
  const url = `${baseUrl}${normalizedPath}`;
  const method = params.method ?? "GET";
  const properties =
    params.properties ?? buildClientProperties(DEFAULT_CLIENT_BUILD_NUMBER);
  const hasBody = params.body !== undefined;
  const headers = buildDiscordRestHeaders({
    properties,
    ...(params.token === undefined ? {} : { token: params.token }),
    ...(hasBody ? { contentType: "application/json" } : {}),
  });
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));

  const response = await fetchFn(url, {
    method,
    headers,
    ...(hasBody ? { body: JSON.stringify(params.body) } : {}),
  });

  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");
    if (response.status === 429) {
      const rateLimit = parseRetryAfterMs(response, responseBody);
      throw new DiscordRateLimitError({
        message: `Discord REST ${method} ${normalizedPath} rate limited (${String(rateLimit.timeout)}ms)`,
        responseBody,
        timeout: rateLimit.timeout,
        limit: rateLimit.limit,
        method,
        path: normalizedPath,
        route: params.route ?? normalizedPath,
        global: rateLimit.global,
      });
    }
    throw new DiscordRestError({
      message: `Discord REST ${method} ${normalizedPath} failed with HTTP ${String(response.status)}`,
      status: response.status,
      responseBody,
    });
  }

  if (response.status === 204) {
    return undefined;
  }
  const text = await response.text();
  if (text.trim().length === 0) {
    return undefined;
  }
  return JSON.parse(text) as unknown;
}

export async function fetchGatewayUrl(params: {
  readonly token: string;
  readonly properties?: DiscordClientProperties;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
}): Promise<string> {
  const data = await discordRestRequest({
    path: "/gateway",
    method: "GET",
    token: params.token,
    ...(params.properties === undefined
      ? {}
      : { properties: params.properties }),
    ...(params.apiBaseUrl === undefined
      ? {}
      : { apiBaseUrl: params.apiBaseUrl }),
    ...(params.fetchImpl === undefined ? {} : { fetchImpl: params.fetchImpl }),
  });
  const parsed = GatewayUrlResponseSchema.parse(data);
  return buildResumeUrl(parsed.url, parsed.url);
}

export type PostStreamPreviewParams = {
  readonly token: string;
  readonly streamKey: string;
  readonly thumbnailDataUrl: string;
  readonly properties?: DiscordClientProperties;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
};

/**
 * Upload a Go-Live stream preview thumbnail to Discord's REST v9 endpoint:
 * `POST /api/v9/streams/{streamKey}/preview`.
 */
export async function postStreamPreview(
  params: PostStreamPreviewParams,
): Promise<void> {
  const path = `/streams/${encodeURIComponent(params.streamKey)}/preview`;
  try {
    await discordRestRequest({
      path,
      method: "POST",
      token: params.token,
      body: { thumbnail: params.thumbnailDataUrl },
      ...(params.properties === undefined
        ? {}
        : { properties: params.properties }),
      ...(params.apiBaseUrl === undefined
        ? {}
        : { apiBaseUrl: params.apiBaseUrl }),
      ...(params.fetchImpl === undefined
        ? {}
        : { fetchImpl: params.fetchImpl }),
    });
  } catch (error) {
    if (error instanceof DiscordRestError) {
      throw new DiscordRestError({
        message: `Discord stream preview upload failed with HTTP ${String(error.status)}`,
        status: error.status,
        responseBody: error.responseBody,
      });
    }
    throw error;
  }
}
