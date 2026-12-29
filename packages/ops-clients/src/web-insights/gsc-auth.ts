import { z } from "zod";

export const GSC_READONLY_SCOPE =
  "https://www.googleapis.com/auth/webmasters.readonly";

export const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

export const ServiceAccountKeySchema = z.object({
  client_email: z.email(),
  private_key: z.string().min(1),
  token_uri: z.url().default(DEFAULT_TOKEN_URI),
});

export type ServiceAccountKey = z.infer<typeof ServiceAccountKeySchema>;

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().default(3600),
  token_type: z.string().min(1).default("Bearer"),
});

export type GscAccessToken = {
  readonly accessToken: string;
  readonly expiresAt: Date;
  readonly tokenType: string;
};

export type ExchangeTokenOptions = {
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: Date | undefined;
  readonly scope?: string | undefined;
};

const PEM_BLOCK_PATTERN =
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g;
const JWT_PATTERN = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const GOOGLE_ACCESS_TOKEN_PATTERN = /ya29\.[\w.-]+/g;
const JSON_ACCESS_TOKEN_PATTERN = /"access_token"\s*:\s*"[^"]+"/g;
const BEARER_PATTERN = /Bearer\s+[\w.~+/=-]+/gi;

export function redactGscSecrets(
  input: string,
  secrets: readonly string[] = [],
): string {
  let sanitized = input;
  for (const secret of secrets) {
    if (secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  sanitized = sanitized.replaceAll(PEM_BLOCK_PATTERN, "[REDACTED_PRIVATE_KEY]");
  sanitized = sanitized.replaceAll(JWT_PATTERN, "[REDACTED_JWT]");
  sanitized = sanitized.replaceAll(
    GOOGLE_ACCESS_TOKEN_PATTERN,
    "[REDACTED_ACCESS_TOKEN]",
  );
  sanitized = sanitized.replaceAll(
    JSON_ACCESS_TOKEN_PATTERN,
    '"access_token":"[REDACTED]"',
  );
  sanitized = sanitized.replaceAll(BEARER_PATTERN, "Bearer [REDACTED]");
  return sanitized;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function encodeJsonBase64Url(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemToPkcs8Der(pem: string): ArrayBuffer {
  const normalized = pem.replaceAll(String.raw`\n`, "\n").trim();
  if (normalized.includes("BEGIN RSA PRIVATE KEY")) {
    throw new Error(
      "Service account private_key must be in PKCS#8 PEM format (BEGIN PRIVATE KEY), not PKCS#1.",
    );
  }
  const match =
    /-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/u.exec(
      normalized,
    );
  const body = match?.[1]?.replaceAll(/\s+/gu, "") ?? "";
  if (body.length === 0) {
    throw new Error(
      "Invalid service account private_key: missing PKCS#8 PEM block.",
    );
  }

  let binary: string;
  try {
    binary = atob(body);
  } catch {
    throw new Error(
      "Invalid service account private_key: base64 decoding failed.",
    );
  }

  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.codePointAt(i) ?? 0;
  }
  return buffer;
}

export function parseServiceAccountKey(
  keyJsonOrParsed: string | ServiceAccountKey,
): ServiceAccountKey {
  let rawValue: unknown = keyJsonOrParsed;
  if (typeof keyJsonOrParsed === "string") {
    try {
      rawValue = JSON.parse(keyJsonOrParsed);
    } catch {
      throw new Error(
        "Invalid GSC service account JSON: failed to parse JSON payload.",
      );
    }
  }

  const parsed = ServiceAccountKeySchema.safeParse(rawValue);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) =>
        issue.path.length > 0 ? issue.path.join(".") : issue.message,
      )
      .join(", ");
    throw new Error(
      `Invalid GSC service account key configuration (invalid fields: ${fields}).`,
    );
  }
  return parsed.data;
}

export async function createServiceAccountJwt(
  key: ServiceAccountKey,
  now: Date = new Date(),
  scope = GSC_READONLY_SCOPE,
): Promise<string> {
  const der = pemToPkcs8Der(key.private_key);
  let cryptoKey: CryptoKey | undefined;
  let importErrorDetail: string | undefined;
  try {
    cryptoKey = await crypto.subtle.importKey(
      "pkcs8",
      der,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    importErrorDetail = redactGscSecrets(detail, [key.private_key]);
  }
  if (cryptoKey === undefined) {
    throw new Error(
      `Failed to import GSC service account private key: ${importErrorDetail ?? "unknown error"}`,
    );
  }

  const issuedAt = Math.floor(now.getTime() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: key.client_email,
    scope,
    aud: key.token_uri,
    iat: issuedAt,
    exp: issuedAt + 3600,
  };

  const signingInput = `${encodeJsonBase64Url(header)}.${encodeJsonBase64Url(payload)}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function exchangeServiceAccountToken(
  keyJsonOrParsed: string | ServiceAccountKey,
  options: ExchangeTokenOptions = {},
): Promise<GscAccessToken> {
  const key = parseServiceAccountKey(keyJsonOrParsed);
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const assertion = await createServiceAccountJwt(key, now, options.scope);
  const secrets = [key.private_key, assertion];

  const formBody = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  let response: Response | undefined;
  let networkErrorDetail: string | undefined;
  try {
    response = await fetchImpl(key.token_uri, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    networkErrorDetail = redactGscSecrets(detail, secrets);
  }
  if (response === undefined) {
    throw new Error(
      `GSC OAuth token exchange network error: ${networkErrorDetail ?? "unknown error"}`,
    );
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    const safeBody = redactGscSecrets(bodyText, secrets).slice(0, 400);
    throw new Error(
      `GSC OAuth token exchange failed (HTTP ${String(response.status)}): ${safeBody || response.statusText}`,
    );
  }

  let jsonPayload: unknown;
  try {
    jsonPayload = await response.json();
  } catch {
    throw new Error("GSC OAuth token exchange returned invalid JSON response.");
  }

  const parsed = TokenResponseSchema.safeParse(jsonPayload);
  if (!parsed.success) {
    throw new Error(
      "GSC OAuth token exchange response missing required access_token.",
    );
  }

  const {
    access_token: accessToken,
    expires_in: expiresIn,
    token_type: tokenType,
  } = parsed.data;

  return {
    accessToken,
    expiresAt: new Date(now.getTime() + expiresIn * 1000),
    tokenType,
  };
}
