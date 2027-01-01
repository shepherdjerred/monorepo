import { createHash, createHmac, randomBytes } from "node:crypto";
import { generateCookie } from "hono/cookie";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import type { z } from "zod";
import { ConnectClaims, LoginClaims } from "#account/contract.ts";
import type { IdentityKind } from "./identity.ts";

export const LOGIN_TTL_SECONDS = 10 * 60;
/**
 * How long a session lasts, by the identity that started it. A forum session is
 * short because it must end after a forum ban even if the forum's notice is lost.
 */
export const SESSION_TTL_SECONDS = {
  minecraft: 30 * 24 * 60 * 60,
  discord: 30 * 24 * 60 * 60,
  forum: 12 * 60 * 60,
} as const satisfies Record<IdentityKind, number>;
export const SESSION_COOKIE = "__Host-storm-account";
export const SESSION_OPTIONS = {
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "Lax",
} as const;

export function privateCookie(
  name: string,
  value: string,
  maxAge: number,
): string {
  return generateCookie(name, value, { ...SESSION_OPTIONS, maxAge });
}

export function setPrivate(
  headers: Headers,
  name: string,
  value: string,
  maxAge: number,
): void {
  headers.append("Set-Cookie", privateCookie(name, value, maxAge));
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function bearerMatches(
  header: string | undefined,
  token: string,
): boolean {
  return (
    header?.startsWith("Bearer ") === true &&
    constantTimeEqual(header.slice("Bearer ".length), token)
  );
}

export function sessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sessionHash(token: string): string {
  return digest(token).toString("hex");
}

/** Reads a link that signs a player in. It cannot prove one for a change. */
export function readLogin(
  token: string | undefined,
  key: Uint8Array,
  now: number,
) {
  return readLink(LoginClaims, token, key, now);
}

/** Reads a link that proves a player for a change. It cannot sign them in. */
export function readConnect(
  token: string | undefined,
  key: Uint8Array,
  now: number,
) {
  return readLink(ConnectClaims, token, key, now);
}

function readLink<Claims extends { issuedAt: number; expiresAt: number }>(
  schema: z.ZodType<Claims>,
  token: string | undefined,
  key: Uint8Array,
  now: number,
): Claims | null {
  const claims = readSigned(schema, token, key);
  return claims !== null &&
    claims.issuedAt <= now &&
    claims.expiresAt > now &&
    claims.expiresAt - claims.issuedAt <= LOGIN_TTL_SECONDS
    ? claims
    : null;
}

/** What a signed message says, if the key signed it. The caller checks its times. */
export function readSigned<Claims>(
  schema: z.ZodType<Claims>,
  token: string | undefined,
  key: Uint8Array,
): Claims | null {
  const match = /^([\w-]{1,1200})\.([\w-]{43})$/u.exec(token ?? "");
  const payload = match?.[1];
  const signature = match?.[2];
  if (payload === undefined || signature === undefined) return null;

  const expected = createHmac("sha256", key)
    .update(payload, "ascii")
    .digest("base64url");
  if (!constantTimeEqual(signature, expected)) {
    return null;
  }
  try {
    const parsed = schema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
