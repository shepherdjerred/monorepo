import { access, readFile } from "node:fs/promises";
import { z } from "zod";
import {
  optionalEnv,
  requireEnv,
} from "@shepherdjerred/root-scripts/lib/run.ts";
import { ANTHROPIC_FEDERATION_ADMIN_TOKEN_PATH } from "#delivery-platform-grants";

const TOKEN_ENDPOINT = "https://api.anthropic.com/v1/oauth/token";
const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const TOKEN_EXCHANGE_TIMEOUT_MS = 10_000;

const TokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    expires_in: z.number().positive(),
  })
  .loose();

const AdminIdentifierSchema = z.string().trim().min(1);

export type AnthropicFederationAdminAuthConfig = {
  readonly identityTokenFile: string;
  readonly organizationId: string;
  readonly federationRuleId: string;
  readonly serviceAccountId: string;
};

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export type AnthropicFederationAdminAuthDeps = {
  readonly fetch?: FetchLike;
  readonly readIdentityToken?: (path: string) => Promise<string>;
  readonly readEnv?: (name: string) => string;
};

async function defaultReadIdentityToken(path: string): Promise<string> {
  const contents = await readFile(path, "utf8");
  const token = contents.trim();
  if (token === "") {
    throw new Error(
      `Anthropic federation admin identity token file ${path} is empty`,
    );
  }
  return token;
}

async function defaultFileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function resolveAdminConfig(
  overrides: Partial<AnthropicFederationAdminAuthConfig> | undefined,
  readEnv: (name: string) => string,
): AnthropicFederationAdminAuthConfig {
  return {
    identityTokenFile: AdminIdentifierSchema.parse(
      overrides?.identityTokenFile ?? ANTHROPIC_FEDERATION_ADMIN_TOKEN_PATH,
    ),
    organizationId: AdminIdentifierSchema.parse(
      overrides?.organizationId ?? readEnv("ANTHROPIC_ADMIN_ORGANIZATION_ID"),
    ),
    federationRuleId: AdminIdentifierSchema.parse(
      overrides?.federationRuleId ??
        readEnv("ANTHROPIC_ADMIN_FEDERATION_RULE_ID"),
    ),
    serviceAccountId: AdminIdentifierSchema.parse(
      overrides?.serviceAccountId ??
        readEnv("ANTHROPIC_ADMIN_SERVICE_ACCOUNT_ID"),
    ),
  };
}

type AdminTokenGrant = {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
};

async function postJwtBearerGrant(
  fetcher: FetchLike,
  config: AnthropicFederationAdminAuthConfig,
  assertion: string,
): Promise<Response> {
  try {
    return await fetcher(TOKEN_ENDPOINT, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TOKEN_EXCHANGE_TIMEOUT_MS),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: JWT_BEARER_GRANT,
        assertion,
        federation_rule_id: config.federationRuleId,
        organization_id: config.organizationId,
        service_account_id: config.serviceAccountId,
      }),
    });
  } catch {
    throw new Error(
      "Anthropic federation admin token exchange request failed; provider output withheld",
    );
  }
}

async function parseTokenResponse(
  response: Response,
): Promise<AdminTokenGrant> {
  if (!response.ok) {
    throw new Error(
      `Anthropic federation admin token exchange failed (HTTP ${String(response.status)}); provider output withheld`,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(
      "Anthropic federation admin token exchange returned invalid JSON; provider output withheld",
    );
  }

  const parsed = TokenResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error(
      "Anthropic federation admin token exchange returned an unexpected body; provider output withheld",
    );
  }

  return {
    accessToken: parsed.data.access_token,
    expiresInSeconds: parsed.data.expires_in,
  };
}

/**
 * Exchange the projected Kubernetes ServiceAccount JWT for a fresh short-lived
 * `org:admin` Anthropic OAuth access token via RFC 7523.
 *
 * Raw HTTP bodies, assertions, and minted tokens are never placed in errors.
 */
export async function exchangeAnthropicFederationAdminToken(options?: {
  readonly config?: Partial<AnthropicFederationAdminAuthConfig>;
  readonly deps?: AnthropicFederationAdminAuthDeps;
}): Promise<AdminTokenGrant> {
  const fetcher = options?.deps?.fetch ?? fetch;
  const readIdentityToken =
    options?.deps?.readIdentityToken ?? defaultReadIdentityToken;
  const readEnv = options?.deps?.readEnv ?? requireEnv;
  const config = resolveAdminConfig(options?.config, readEnv);

  const rawAssertion = await readIdentityToken(config.identityTokenFile);
  const assertion = rawAssertion.trim();
  if (assertion === "") {
    throw new Error(
      `Anthropic federation admin identity token file ${config.identityTokenFile} is empty`,
    );
  }

  const response = await postJwtBearerGrant(fetcher, config, assertion);
  return parseTokenResponse(response);
}

/**
 * Resolve `ANTHROPIC_AUTH_TOKEN` for local `tofu-stack.ts` runs: accepts an
 * explicit `ANTHROPIC_AUTH_TOKEN` from `ant auth login --scope org:admin`, or
 * exchanges the projected admin identity token when present.
 */
export async function resolveLocalAnthropicFederationAuthToken(options?: {
  readonly readOptionalEnv?: (name: string) => string | null;
  readonly fileExists?: (path: string) => Promise<boolean>;
  readonly deps?: AnthropicFederationAdminAuthDeps;
}): Promise<string> {
  const readOptional = options?.readOptionalEnv ?? optionalEnv;
  const explicit = readOptional("ANTHROPIC_AUTH_TOKEN");
  if (explicit !== null && explicit.trim() !== "") {
    return explicit.trim();
  }
  const tokenPath =
    readOptional("ANTHROPIC_ADMIN_IDENTITY_TOKEN_FILE") ??
    ANTHROPIC_FEDERATION_ADMIN_TOKEN_PATH;
  const exists = options?.fileExists ?? defaultFileExists;
  if (await exists(tokenPath)) {
    const minted = await exchangeAnthropicFederationAdminToken({
      config: { identityTokenFile: tokenPath },
      ...(options?.deps === undefined ? {} : { deps: options.deps }),
    });
    return minted.accessToken;
  }
  throw new Error(
    `anthropic-federation requires ANTHROPIC_AUTH_TOKEN or a projected admin identity token at ${tokenPath}`,
  );
}
