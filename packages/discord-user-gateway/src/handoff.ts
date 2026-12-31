import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  DEFAULT_CLIENT_BUILD_NUMBER,
  buildClientProperties,
  buildDiscordRestHeaders,
  buildMinimalDiscordHeaders,
  type DiscordClientProfileName,
  type DiscordClientProperties,
} from "./fingerprint.ts";
import {
  DISCORD_API_BASE_URL,
  formatUserTag,
  type GatewayFetchLike,
} from "./protocol.ts";
import { DiscordRateLimitError, DiscordRestError } from "./rest.ts";

const UserMeResponseSchema = z.object({
  id: z.string().min(1),
  username: z.string(),
  discriminator: z.string().optional(),
});

const AuthSessionSchema = z.object({
  id_hash: z.string().min(1),
  approx_last_used_time: z.string().optional(),
  client_info: z.object({
    os: z.string(),
    platform: z.string(),
    location: z.string(),
  }),
});

const AuthSessionsResponseSchema = z.object({
  user_sessions: z.array(AuthSessionSchema).default([]),
});

const HandoffCreateResponseSchema = z.object({
  handoff_token: z.string().min(1),
});

const HandoffExchangeResponseSchema = z.object({
  token: z.string().min(1),
  user: UserMeResponseSchema.optional(),
});

const RateLimitSchema = z.object({
  retry_after: z.number().nonnegative().optional(),
  global: z.boolean().optional(),
});

export type AuthSessionSummary = {
  readonly idHash: string;
  readonly os: string;
  readonly platform: string;
  readonly location: string;
  readonly approxLastUsedTime: string | null;
};

export type UserTokenCheckResult = {
  readonly ok: boolean;
  readonly status: number;
  readonly user: {
    readonly id: string;
    readonly username: string;
    readonly tag: string;
  } | null;
  readonly sessions: readonly AuthSessionSummary[];
};

export type MintHandoffResult = {
  readonly token: string;
  readonly user: {
    readonly id: string;
    readonly username: string;
    readonly tag: string;
  } | null;
  readonly properties: DiscordClientProperties;
};

function normalizeBaseUrl(apiBaseUrl?: string): string {
  return (apiBaseUrl ?? DISCORD_API_BASE_URL).replace(/\/+$/, "");
}

function parseRateLimitBody(
  response: Response,
  responseBody: string,
): { readonly seconds: number; readonly global: boolean } {
  const headerGlobal = response.headers.get("x-ratelimit-global") === "true";
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(responseBody);
  } catch {
    return { seconds: 1, global: headerGlobal };
  }
  const parsed = RateLimitSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return { seconds: 1, global: headerGlobal };
  }
  return {
    seconds: parsed.data.retry_after ?? 1,
    global: parsed.data.global ?? headerGlobal,
  };
}

function throwForFailedResponse(params: {
  readonly response: Response;
  readonly responseBody: string;
  readonly method: string;
  readonly path: string;
}): never {
  if (params.response.status === 429) {
    const { seconds, global } = parseRateLimitBody(
      params.response,
      params.responseBody,
    );
    throw new DiscordRateLimitError({
      message: `Discord REST ${params.method} ${params.path} rate limited (${String(Math.ceil(seconds * 1000))}ms)`,
      responseBody: params.responseBody,
      timeout: Math.ceil(seconds * 1000),
      limit: 0,
      method: params.method,
      path: params.path,
      route: params.path,
      global,
    });
  }
  throw new DiscordRestError({
    message: `Discord REST ${params.method} ${params.path} failed with HTTP ${String(params.response.status)}`,
    status: params.response.status,
    responseBody: params.responseBody,
  });
}

/**
 * Safely inspect a user token using minimal headers (NO `X-Super-Properties`),
 * which never triggers Discord's browser-binding invalidation regardless of
 * which client minted the token.
 */
export async function checkUserToken(params: {
  readonly token: string;
  readonly includeSessions?: boolean;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
}): Promise<UserTokenCheckResult> {
  const baseUrl = normalizeBaseUrl(params.apiBaseUrl);
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));
  const headers = buildMinimalDiscordHeaders({ token: params.token });

  const meRes = await fetchFn(`${baseUrl}/users/@me`, {
    method: "GET",
    headers,
  });
  if (!meRes.ok) {
    return { ok: false, status: meRes.status, user: null, sessions: [] };
  }

  const rawMe = UserMeResponseSchema.parse(await meRes.json());
  const user = {
    id: rawMe.id,
    username: rawMe.username,
    tag: formatUserTag(rawMe),
  };

  if (params.includeSessions === false) {
    return { ok: true, status: meRes.status, user, sessions: [] };
  }

  const sessionsRes = await fetchFn(`${baseUrl}/auth/sessions`, {
    method: "GET",
    headers,
  });
  if (!sessionsRes.ok) {
    return { ok: true, status: meRes.status, user, sessions: [] };
  }

  const rawSessions = AuthSessionsResponseSchema.parse(
    await sessionsRes.json(),
  );
  return {
    ok: true,
    status: meRes.status,
    user,
    sessions: rawSessions.user_sessions.map((session) => ({
      idHash: session.id_hash,
      os: session.client_info.os,
      platform: session.client_info.platform,
      location: session.client_info.location,
      approxLastUsedTime: session.approx_last_used_time ?? null,
    })),
  };
}

/**
 * Mint an independent session token bound to `targetProperties` via Discord's
 * same-IP `/auth/handoff` -> `/auth/handoff/exchange` flow.
 *
 * Uses minimal headers (no `X-Super-Properties`) on `/auth/handoff` create so
 * the source token is never invalidated regardless of its originating browser,
 * then sends `targetProperties` (and NO `Authorization` header) on exchange.
 */
export async function mintHandoffToken(params: {
  readonly sourceToken: string;
  readonly targetProfile?: DiscordClientProfileName;
  readonly targetProperties?: DiscordClientProperties;
  readonly buildNumber?: number;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
}): Promise<MintHandoffResult> {
  const baseUrl = normalizeBaseUrl(params.apiBaseUrl);
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));
  const key = randomUUID();

  const createRes = await fetchFn(`${baseUrl}/auth/handoff`, {
    method: "POST",
    headers: buildMinimalDiscordHeaders({
      token: params.sourceToken,
      contentType: "application/json",
    }),
    body: JSON.stringify({ key }),
  });
  if (!createRes.ok) {
    const body = await createRes.text().catch(() => "");
    throwForFailedResponse({
      response: createRes,
      responseBody: body,
      method: "POST",
      path: "/auth/handoff",
    });
  }
  const { handoff_token: handoffToken } = HandoffCreateResponseSchema.parse(
    await createRes.json(),
  );

  const profile = params.targetProfile ?? "chrome";
  const targetProperties =
    params.targetProperties ??
    buildClientProperties(params.buildNumber ?? DEFAULT_CLIENT_BUILD_NUMBER, {
      profile,
    });

  const exchangeRes = await fetchFn(`${baseUrl}/auth/handoff/exchange`, {
    method: "POST",
    headers: buildDiscordRestHeaders({
      properties: targetProperties,
      profile,
      contentType: "application/json",
    }),
    body: JSON.stringify({ key, handoff_token: handoffToken }),
  });
  if (!exchangeRes.ok) {
    const body = await exchangeRes.text().catch(() => "");
    throwForFailedResponse({
      response: exchangeRes,
      responseBody: body,
      method: "POST",
      path: "/auth/handoff/exchange",
    });
  }

  const exchanged = HandoffExchangeResponseSchema.parse(
    await exchangeRes.json(),
  );
  return {
    token: exchanged.token,
    user:
      exchanged.user === undefined
        ? null
        : {
            id: exchanged.user.id,
            username: exchanged.user.username,
            tag: formatUserTag(exchanged.user),
          },
    properties: targetProperties,
  };
}

/**
 * Revoke a single session token cleanly (used to clean up sacrificial test
 * handoff tokens without affecting any other sessions on the account).
 */
export async function logoutUserToken(params: {
  readonly token: string;
  readonly apiBaseUrl?: string;
  readonly fetchImpl?: GatewayFetchLike;
}): Promise<boolean> {
  const baseUrl = normalizeBaseUrl(params.apiBaseUrl);
  const fetchFn: GatewayFetchLike =
    params.fetchImpl ?? ((input, init) => fetch(input, init));
  const res = await fetchFn(`${baseUrl}/auth/logout`, {
    method: "POST",
    headers: buildMinimalDiscordHeaders({
      token: params.token,
      contentType: "application/json",
    }),
    body: JSON.stringify({ provider: null, voip_provider: null }),
  });
  return res.ok;
}
