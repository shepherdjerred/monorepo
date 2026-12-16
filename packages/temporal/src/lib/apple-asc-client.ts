import { createSign } from "node:crypto";
import { z } from "zod";

export const ASC_API_BASE_URL = "https://api.appstoreconnect.apple.com/v1";
export const ASC_JWT_TTL_SECONDS = 10 * 60;

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_PAGES = 50;

export type AscFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const AscCertificateSchema = z.object({
  id: z.string(),
  type: z.literal("certificates"),
  attributes: z.object({
    name: z.string().nullable().optional(),
    displayName: z.string().nullable().optional(),
    certificateType: z.string().nullable().optional(),
    serialNumber: z.string().nullable().optional(),
    platform: z.string().nullable().optional(),
    expirationDate: z.string().nullable().optional(),
    activated: z.boolean().nullable().optional(),
  }),
});

export const AscProfileSchema = z.object({
  id: z.string(),
  type: z.literal("profiles"),
  attributes: z.object({
    name: z.string().nullable().optional(),
    platform: z.string().nullable().optional(),
    profileState: z.string().nullable().optional(),
    profileType: z.string().nullable().optional(),
    expirationDate: z.string().nullable().optional(),
    uuid: z.string().nullable().optional(),
  }),
});

const AscRelationshipDataSchema = z.object({
  id: z.string(),
  type: z.string(),
});

export const AscBundleIdSchema = z.object({
  id: z.string(),
  type: z.literal("bundleIds"),
  attributes: z.object({
    name: z.string().nullable().optional(),
    identifier: z.string(),
    platform: z.string().nullable().optional(),
    seedId: z.string().nullable().optional(),
  }),
  relationships: z
    .object({
      bundleIdCapabilities: z
        .object({
          data: z.array(AscRelationshipDataSchema).optional(),
        })
        .optional(),
    })
    .optional(),
});

export const AscIncludedResourceSchema = z.object({
  id: z.string(),
  type: z.string(),
  attributes: z
    .object({
      capabilityType: z.string().nullable().optional(),
    })
    .optional(),
});

const AscLinksSchema = z
  .object({
    self: z.string().optional(),
    next: z.string().nullable().optional(),
  })
  .optional();

export type AscCertificate = z.infer<typeof AscCertificateSchema>;
export type AscProfile = z.infer<typeof AscProfileSchema>;
export type AscBundleId = z.infer<typeof AscBundleIdSchema>;
export type AscIncludedResource = z.infer<typeof AscIncludedResourceSchema>;

function normalizePrivateKey(privateKey: string): string {
  const normalized = privateKey.replaceAll(String.raw`\n`, "\n").trim();
  if (
    !normalized.includes("-----BEGIN") ||
    !normalized.includes("PRIVATE KEY-----")
  ) {
    throw new Error("ASC_PRIVATE_KEY must be a PEM private key");
  }
  return `${normalized}\n`;
}

/**
 * Sign a short-lived ES256 App Store Connect API v1 JWT (default 10m TTL)
 * using IEEE P1363 signature encoding as required by JWS ES256 (RFC 7515).
 */
export function createAscJwt(input: {
  readonly issuerId: string;
  readonly keyId: string;
  readonly privateKey: string;
  readonly nowSeconds?: number;
  readonly ttlSeconds?: number;
}): string {
  const issuedAt = Math.floor(input.nowSeconds ?? Date.now() / 1000);
  const ttlSeconds = input.ttlSeconds ?? ASC_JWT_TTL_SECONDS;
  const header = Buffer.from(
    JSON.stringify({ alg: "ES256", kid: input.keyId, typ: "JWT" }),
    "utf8",
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: input.issuerId,
      iat: issuedAt,
      exp: issuedAt + ttlSeconds,
      aud: "appstoreconnect-v1",
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signer = createSign("SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign({
    key: normalizePrivateKey(input.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${signature.toString("base64url")}`;
}

export async function fetchAscPaginated<T>(input: {
  readonly url: string;
  readonly jwt: string;
  readonly itemSchema: z.ZodType<T>;
  readonly fetchFn?: AscFetch;
  readonly expectedOrigin?: string;
}): Promise<{
  readonly data: T[];
  readonly included: AscIncludedResource[];
}> {
  const fetchFn = input.fetchFn ?? fetch;
  const PageSchema = z.object({
    data: z.array(input.itemSchema),
    included: z.array(AscIncludedResourceSchema).optional(),
    links: AscLinksSchema,
  });
  const origin = input.expectedOrigin ?? new URL(input.url).origin;
  const data: T[] = [];
  const included: AscIncludedResource[] = [];

  let nextUrl: string | undefined = input.url;
  let pagesFetched = 0;

  while (nextUrl !== undefined) {
    pagesFetched += 1;
    if (pagesFetched > MAX_PAGES) {
      throw new Error(
        `App Store Connect pagination exceeded ${String(MAX_PAGES)} pages for ${input.url}`,
      );
    }
    const parsedUrl = new URL(nextUrl);
    if (parsedUrl.origin !== origin) {
      throw new Error(
        `Refusing to send App Store Connect JWT to unexpected origin ${parsedUrl.origin}`,
      );
    }
    const response = await fetchFn(parsedUrl.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${input.jwt}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `App Store Connect GET ${parsedUrl.pathname} failed (${String(response.status)}): ${body.slice(0, 500)}`,
      );
    }
    const page = PageSchema.parse(await response.json());
    data.push(...page.data);
    if (page.included !== undefined) {
      included.push(...page.included);
    }
    const nextLink = page.links?.next;
    nextUrl =
      typeof nextLink === "string" && nextLink.length > 0
        ? nextLink
        : undefined;
  }

  return { data, included };
}
