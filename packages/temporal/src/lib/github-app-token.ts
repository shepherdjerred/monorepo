import { createPrivateKey } from "node:crypto";
import { z } from "zod/v4";
import {
  GITHUB_API_URL,
  githubRestFetch,
} from "@shepherdjerred/ops-clients/github/api.ts";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

export type GitHubAppEnv = {
  readonly GITHUB_APP_ID?: string;
  readonly GITHUB_APP_INSTALLATION_ID?: string;
  readonly GITHUB_APP_PRIVATE_KEY?: string;
  readonly GITHUB_API_URL?: string;
};

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type GitHubAppTokenDeps = {
  readonly env?: GitHubAppEnv;
  readonly fetch?: FetchLike;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly permissions?:
    | Readonly<Record<string, "read">>
    | { readonly issues: "write" }
    | { readonly contents: "write"; readonly pull_requests: "read" | "write" };
  readonly repositories?: readonly string[];
};

export type GitHubAppTokenResult = {
  readonly token: string;
  readonly expiresAt: Date;
};

const JWT_TTL_SECONDS = 9 * 60;
const JsonRecordSchema = z.record(z.string(), z.unknown());

function adaptFetchLike(fetchFn: FetchLike): Fetch {
  return (url, init) => fetchFn(String(url), init ?? {});
}

function requiredEnv(env: GitHubAppEnv, key: keyof GitHubAppEnv): string {
  const value = env[key];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${key} is required for GitHub App authentication`);
  }
  return value.trim();
}

function requireNumericEnv(env: GitHubAppEnv, key: keyof GitHubAppEnv): string {
  const value = requiredEnv(env, key);
  if (!/^\d+$/.test(value)) {
    throw new Error(`${key} must be a numeric GitHub App identifier`);
  }
  return value;
}

export function normalizePrivateKey(privateKey: string): string {
  const normalized = privateKey.replaceAll(String.raw`\n`, "\n").trim();
  if (
    !normalized.includes("-----BEGIN") ||
    !normalized.includes("PRIVATE KEY-----")
  ) {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a PEM private key");
  }
  return `${normalized}\n`;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function utf8Base64UrlEncode(value: string): string {
  return base64UrlEncode(new TextEncoder().encode(value));
}

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  // GitHub's App settings UI downloads keys in PKCS#1 form
  // (`BEGIN RSA PRIVATE KEY`), but WebCrypto's importKey only takes PKCS#8.
  // node:crypto's createPrivateKey accepts both formats, so we round-trip
  // through it to land in PKCS#8 DER before handing off to WebCrypto.
  const normalized = normalizePrivateKey(pem);
  const pkcs8Der = createPrivateKey({ key: normalized, format: "pem" }).export({
    format: "der",
    type: "pkcs8",
  });
  return await crypto.subtle.importKey(
    "pkcs8",
    pkcs8Der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

function processEnv(): GitHubAppEnv {
  const appId = Bun.env["GITHUB_APP_ID"];
  const installationId = Bun.env["GITHUB_APP_INSTALLATION_ID"];
  const privateKey = Bun.env["GITHUB_APP_PRIVATE_KEY"];
  const apiUrl = Bun.env["GITHUB_API_URL"];
  return {
    ...(appId === undefined ? {} : { GITHUB_APP_ID: appId }),
    ...(installationId === undefined
      ? {}
      : { GITHUB_APP_INSTALLATION_ID: installationId }),
    ...(privateKey === undefined ? {} : { GITHUB_APP_PRIVATE_KEY: privateKey }),
    ...(apiUrl === undefined ? {} : { GITHUB_API_URL: apiUrl }),
  };
}

export async function createGitHubAppJwt(input: {
  readonly appId: string;
  readonly privateKey: string;
  readonly now?: () => number;
}): Promise<string> {
  const nowMs = input.now?.() ?? Date.now();
  const issuedAt = Math.floor(nowMs / 1000) - 60;
  const expiresAt = issuedAt + JWT_TTL_SECONDS;
  const header = utf8Base64UrlEncode(
    JSON.stringify({ alg: "RS256", typ: "JWT" }),
  );
  const payload = utf8Base64UrlEncode(
    JSON.stringify({
      iat: issuedAt,
      exp: expiresAt,
      iss: input.appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const key = await importPrivateKey(input.privateKey);
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

function requireRecord(value: unknown): Record<string, unknown> {
  const parsed = JsonRecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error("GitHub App token response must be an object");
  }
  return parsed.data;
}

function parseAccessTokenResponse(
  value: unknown,
  nowMs: number,
): GitHubAppTokenResult {
  const response = requireRecord(value);

  const token = response["token"];
  if (typeof token !== "string" || token.trim() === "") {
    throw new Error("GitHub App token response did not include a token");
  }

  const expiresAtRaw = response["expires_at"];
  if (typeof expiresAtRaw !== "string" || expiresAtRaw.trim() === "") {
    throw new Error("GitHub App token response did not include expires_at");
  }

  const expiresAt = new Date(expiresAtRaw);
  if (!Number.isFinite(expiresAt.getTime())) {
    throw new TypeError(
      "GitHub App token response included invalid expires_at",
    );
  }
  if (expiresAt.getTime() <= nowMs) {
    throw new Error("GitHub App installation token is already expired");
  }

  return { token, expiresAt };
}

const RETRYABLE_TOKEN_STATUSES = new Set([429, 502, 503, 504]);
const TOKEN_MAX_ATTEMPTS = 4;

function sleepFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function retryAfterDelayMs(value: string, nowMs: number): number | undefined {
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const deadlineMs = Date.parse(value);
  return Number.isFinite(deadlineMs)
    ? Math.max(0, deadlineMs - nowMs)
    : undefined;
}

function retryDelayMs(
  response: Response,
  nowMs: number,
  attempt: number,
  random: () => number,
): number {
  if (response.status === 429) {
    const retryAfter = response.headers.get("Retry-After");
    if (retryAfter !== null) {
      const delayMs = retryAfterDelayMs(retryAfter, nowMs);
      if (delayMs !== undefined) {
        return delayMs;
      }
    }

    const rateLimitReset = response.headers.get("X-RateLimit-Reset");
    if (rateLimitReset !== null) {
      const resetSeconds = Number(rateLimitReset);
      if (Number.isFinite(resetSeconds) && resetSeconds >= 0) {
        return Math.max(0, Math.ceil(resetSeconds * 1000 - nowMs));
      }
    }
  }
  return 200 * 2 ** (attempt - 1) + Math.floor(random() * 100);
}

export async function createGitHubAppInstallationToken(
  deps: GitHubAppTokenDeps = {},
): Promise<GitHubAppTokenResult> {
  const env = deps.env ?? processEnv();
  const fetchFn = deps.fetch ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const random = deps.random ?? Math.random;
  const sleep = deps.sleep ?? sleepFor;
  const nowMs = now();
  const appId = requireNumericEnv(env, "GITHUB_APP_ID");
  const installationId = requireNumericEnv(env, "GITHUB_APP_INSTALLATION_ID");
  const privateKey = requiredEnv(env, "GITHUB_APP_PRIVATE_KEY");
  const apiBaseUrl = env.GITHUB_API_URL ?? GITHUB_API_URL;
  const jwt = await createGitHubAppJwt({ appId, privateKey, now });
  const adaptedFetch = adaptFetchLike(fetchFn);

  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= TOKEN_MAX_ATTEMPTS; attempt += 1) {
    const response = await githubRestFetch({
      path: `/app/installations/${installationId}/access_tokens`,
      method: "POST",
      token: jwt,
      baseUrl: apiBaseUrl,
      body: {
        permissions: deps.permissions,
        repositories: deps.repositories,
      },
      fetch: adaptedFetch,
    });
    if (response.ok) {
      const payload = JsonRecordSchema.safeParse(await response.json());
      return parseAccessTokenResponse(
        payload.success ? payload.data : null,
        nowMs,
      );
    }
    const body = await response.text();
    lastError = new Error(
      `GitHub App installation token request failed with ${String(response.status)} ${response.statusText}: ${body}`,
    );
    if (
      attempt === TOKEN_MAX_ATTEMPTS ||
      !RETRYABLE_TOKEN_STATUSES.has(response.status)
    ) {
      throw lastError;
    }
    const delayMs = retryDelayMs(response, now(), attempt, random);
    await sleep(delayMs);
  }
  throw lastError ?? new Error("GitHub App installation token request failed");
}

/** A token that can push a branch to this repository and open its PR. */
export async function createPullRequestToken(
  deps: Omit<GitHubAppTokenDeps, "permissions" | "repositories"> = {},
): Promise<string> {
  const { token } = await createGitHubAppInstallationToken({
    ...deps,
    permissions: { contents: "write", pull_requests: "write" },
    repositories: ["monorepo"],
  });
  return token;
}

function parseAppSlugResponse(value: unknown): string {
  const response = requireRecord(value);
  const slug = response["slug"];
  if (typeof slug !== "string" || slug.trim() === "") {
    throw new Error("GitHub App identity response did not include a slug");
  }
  return slug.trim();
}

/**
 * The URL-friendly slug of the authenticated GitHub App (`GET /app`), e.g.
 * `long-summer-intern`. The request is signed with a JWT minted from the
 * numeric `GITHUB_APP_ID` + private key, so the slug it returns is the app's
 * own current slug — the stable identity a caller pins a PR author against
 * without hard-coding a login that an app rename would silently break.
 */
export async function resolveGitHubAppSlug(
  deps: GitHubAppTokenDeps = {},
): Promise<string> {
  const env = deps.env ?? processEnv();
  const fetchFn = deps.fetch ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const appId = requireNumericEnv(env, "GITHUB_APP_ID");
  const privateKey = requiredEnv(env, "GITHUB_APP_PRIVATE_KEY");
  const apiBaseUrl = env.GITHUB_API_URL ?? GITHUB_API_URL;
  const jwt = await createGitHubAppJwt({ appId, privateKey, now });
  const response = await githubRestFetch({
    path: "/app",
    method: "GET",
    token: jwt,
    baseUrl: apiBaseUrl,
    fetch: adaptFetchLike(fetchFn),
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `GitHub App identity request failed with ${String(response.status)} ${response.statusText}: ${body}`,
    );
  }
  const payload = JsonRecordSchema.safeParse(await response.json());
  return parseAppSlugResponse(payload.success ? payload.data : null);
}

async function main(): Promise<void> {
  try {
    const result = await createGitHubAppInstallationToken();
    process.stdout.write(`${result.token}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (import.meta.main) {
  void main();
}
