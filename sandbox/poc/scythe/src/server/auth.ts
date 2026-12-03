import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { SessionInfoSchema, type SessionInfo } from "#shared/contract.ts";

export const SESSION_COOKIE_NAME = "scythe_session";
export const HOTSEAT_SEAT_HEADER = "x-scythe-seat";

const DEV_FALLBACK_SECRET = "scythe-dev-session-secret-change-in-prod";

const SignedSessionPayloadSchema = SessionInfoSchema.extend({
  playerId: z.uuid(),
});

function resolveSessionSecret(secretOverride?: string): string {
  if (secretOverride !== undefined && secretOverride.length > 0) {
    return secretOverride;
  }
  const envSecret = Bun.env["SCYTHE_SESSION_SECRET"]?.trim();
  return envSecret !== undefined && envSecret.length > 0
    ? envSecret
    : DEV_FALLBACK_SECRET;
}

export function signSessionToken(
  session: SessionInfo,
  secretOverride?: string,
): string {
  const secret = resolveSessionSecret(secretOverride);
  const payloadB64 = Buffer.from(JSON.stringify(session), "utf8").toString(
    "base64url",
  );
  const sigB64 = createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sigB64}`;
}

export function verifySessionToken(
  token: string,
  secretOverride?: string,
): SessionInfo | null {
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  if (sigB64.includes(".")) {
    return null;
  }

  const secret = resolveSessionSecret(secretOverride);
  const expectedSig = createHmac("sha256", secret)
    .update(payloadB64)
    .digest("base64url");

  const actualBuf = Buffer.from(sigB64, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const rawJson: unknown = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    );
    const parsed = SignedSessionPayloadSchema.safeParse(rawJson);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function parseCookieHeader(
  cookieHeader: string | undefined,
  cookieName: string,
): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return undefined;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === cookieName) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export function serializeSessionCookie(
  session: SessionInfo,
  options?: { readonly secret?: string; readonly secure?: boolean },
): string {
  const token = signSessionToken(session, options?.secret);
  const securePart = options?.secure === true ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${securePart}`;
}

export function resolveSessionFromRequest(
  req: Request,
  secretOverride?: string,
): { readonly session: SessionInfo; readonly isNew: boolean } {
  const cookieHeader = req.headers.get("cookie") ?? undefined;
  const rawToken = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME);
  if (rawToken !== undefined) {
    const verified = verifySessionToken(rawToken, secretOverride);
    if (verified !== null) {
      return { session: verified, isNew: false };
    }
  }
  return {
    session: {
      playerId: crypto.randomUUID(),
      displayName: "Guest",
    },
    isNew: true,
  };
}

export function parseHotseatSeatHeader(req: Request): number | null {
  const raw = req.headers.get(HOTSEAT_SEAT_HEADER);
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return /^[0-4]$/u.test(trimmed) ? Number(trimmed) : null;
}

export function hashPlayerToken(playerId: string): string {
  return createHash("sha256").update(playerId).digest("hex");
}
