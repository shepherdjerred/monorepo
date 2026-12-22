import { z } from "zod";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

export const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
export const PINTEREST_SANDBOX_API_BASE =
  "https://api-sandbox.pinterest.com/v5";
export const PINTEREST_OAUTH_AUTHORIZE_URL = "https://www.pinterest.com/oauth/";
export const DEFAULT_PINTEREST_AD_ACCOUNT_ID = "549768245877";

export const DEFAULT_PINTEREST_OAUTH_SCOPES = [
  "ads:read",
  "ads:write",
  "boards:read",
  "boards:write",
  "pins:read",
  "pins:write",
  "user_accounts:read",
] as const;

const PINTEREST_TOKEN_TIMEOUT_MS = 30_000;

export type PinterestAuthCredentials =
  | {
      readonly mode: "access_token";
      readonly accessToken: string;
    }
  | {
      readonly mode: "refresh_token";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly refreshToken: string;
    }
  | {
      readonly mode: "client_credentials";
      readonly clientId: string;
      readonly clientSecret: string;
      readonly scope?: string | undefined;
    };

const PinterestTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().min(1).default("bearer"),
  expires_in: z.number().positive().default(2_592_000),
  scope: z.string().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.number().positive().optional(),
});

export type PinterestAccessToken = {
  readonly accessToken: string;
  readonly tokenType: string;
  readonly expiresAt: Date;
  readonly scope?: string | undefined;
  readonly refreshToken?: string | undefined;
  readonly refreshTokenExpiresIn?: number | undefined;
};

export type ExchangePinterestTokenOptions = {
  readonly apiBase?: string | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly now?: Date | undefined;
};

const PINTEREST_TOKEN_PATTERN = /pina_[\w-]+/g;
const JSON_SECRET_FIELD_PATTERN =
  /"(?:access_token|refresh_token|client_secret)"\s*:\s*"[^"]+"/g;
const BEARER_PATTERN = /Bearer\s+[\w.~+/=-]+/gi;
const BASIC_PATTERN = /Basic\s+[A-Z0-9+/=]+/gi;

export function redactPinterestSecrets(
  input: string,
  secrets: readonly string[] = [],
): string {
  let sanitized = input;
  for (const secret of secrets) {
    if (secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  sanitized = sanitized.replaceAll(
    PINTEREST_TOKEN_PATTERN,
    "[REDACTED_PINTEREST_TOKEN]",
  );
  sanitized = sanitized.replaceAll(
    JSON_SECRET_FIELD_PATTERN,
    '"token":"[REDACTED]"',
  );
  sanitized = sanitized.replaceAll(BEARER_PATTERN, "Bearer [REDACTED]");
  sanitized = sanitized.replaceAll(BASIC_PATTERN, "Basic [REDACTED]");
  return sanitized;
}

export function buildPinterestAuthorizeUrl(input: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scopes?: readonly string[] | undefined;
  readonly state: string;
}): string {
  const scopes = input.scopes ?? DEFAULT_PINTEREST_OAUTH_SCOPES;
  const query = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: scopes.join(","),
    state: input.state,
  });
  return `${PINTEREST_OAUTH_AUTHORIZE_URL}?${query.toString()}`;
}

function encodeBasicAuth(clientId: string, clientSecret: string): string {
  return Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
}

function parseJsonOrThrow(rawText: string, context: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    throw new Error(`${context} returned invalid JSON`);
  }
}

async function postTokenEndpoint(input: {
  readonly apiBase: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly form: URLSearchParams;
  readonly secrets: readonly string[];
  readonly context: string;
  readonly fetchImpl: Fetch;
  readonly now: Date;
}): Promise<PinterestAccessToken> {
  const basicAuth = encodeBasicAuth(input.clientId, input.clientSecret);
  const allSecrets = [...input.secrets, input.clientSecret, basicAuth];

  const response = await input.fetchImpl(`${input.apiBase}/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: input.form.toString(),
    signal: AbortSignal.timeout(PINTEREST_TOKEN_TIMEOUT_MS),
  });

  const rawText = await response.text();
  if (!response.ok) {
    const safeText = redactPinterestSecrets(rawText, allSecrets);
    throw new Error(
      `${input.context} failed with HTTP ${String(response.status)}: ${safeText.slice(0, 500)}`,
    );
  }

  const parsed = PinterestTokenResponseSchema.parse(
    parseJsonOrThrow(rawText, input.context),
  );
  return {
    accessToken: parsed.access_token,
    tokenType: parsed.token_type,
    expiresAt: new Date(input.now.getTime() + parsed.expires_in * 1000),
    scope: parsed.scope,
    refreshToken: parsed.refresh_token,
    refreshTokenExpiresIn: parsed.refresh_token_expires_in,
  };
}

export async function exchangePinterestToken(
  credentials: PinterestAuthCredentials,
  options: ExchangePinterestTokenOptions = {},
): Promise<PinterestAccessToken> {
  const apiBase = options.apiBase ?? PINTEREST_API_BASE;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();

  if (credentials.mode === "access_token") {
    return {
      accessToken: credentials.accessToken,
      tokenType: "bearer",
      expiresAt: new Date(now.getTime() + 2_592_000_000),
    };
  }

  if (credentials.mode === "refresh_token") {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
    });
    return postTokenEndpoint({
      apiBase,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      form,
      secrets: [credentials.refreshToken],
      context: "Pinterest OAuth token refresh",
      fetchImpl,
      now,
    });
  }

  const form = new URLSearchParams({
    grant_type: "client_credentials",
    scope: credentials.scope ?? "ads:read",
  });
  return postTokenEndpoint({
    apiBase,
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    form,
    secrets: [],
    context: "Pinterest OAuth client credentials",
    fetchImpl,
    now,
  });
}

export async function exchangePinterestAuthorizationCode(input: {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly code: string;
  readonly redirectUri: string;
  readonly continuousRefresh?: boolean | undefined;
  readonly apiBase?: string | undefined;
  readonly fetchImpl?: Fetch | undefined;
  readonly now?: Date | undefined;
}): Promise<PinterestAccessToken> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  if (input.continuousRefresh !== false) {
    form.set("continuous_refresh", "true");
  }
  return postTokenEndpoint({
    apiBase: input.apiBase ?? PINTEREST_API_BASE,
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    form,
    secrets: [input.code],
    context: "Pinterest OAuth authorization code exchange",
    fetchImpl: input.fetchImpl ?? fetch,
    now: input.now ?? new Date(),
  });
}
