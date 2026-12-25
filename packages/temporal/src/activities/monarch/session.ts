import { readFile } from "node:fs/promises";
import { z } from "zod/v4";
import { MONARCH_AUTH_EXPIRED_ERROR_TYPE } from "#shared/reports/monarch-export-report.ts";

export class MonarchAuthExpiredError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = MONARCH_AUTH_EXPIRED_ERROR_TYPE;
  }
}

export const MonarchSessionSchema = z.object({
  createdAt: z.string(),
  headers: z.record(z.string(), z.string()).default({}),
  cookies: z.array(
    z.object({
      domain: z.string(),
      expires: z.number(),
      httpOnly: z.boolean(),
      name: z.string(),
      path: z.string(),
      sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
      secure: z.boolean(),
      value: z.string(),
    }),
  ),
});

export type MonarchSession = z.infer<typeof MonarchSessionSchema>;
export type MonarchCookie = MonarchSession["cookies"][number];

export function findSessionCookie(
  cookies: readonly MonarchCookie[],
): MonarchCookie | undefined {
  return cookies.find(
    (cookie) => cookie.name === "session_id" || cookie.name === "sessionid",
  );
}

export function getSessionExpiryTimestampSeconds(
  session: MonarchSession,
): number | null {
  const sessionCookie = findSessionCookie(session.cookies);
  if (sessionCookie === undefined || sessionCookie.expires <= 0) {
    return null;
  }
  return Math.floor(sessionCookie.expires);
}

export function buildCookieHeader(
  cookies: readonly MonarchCookie[],
  nowMs = Date.now(),
): string {
  return cookies
    .filter((cookie) => cookie.expires < 0 || cookie.expires * 1000 > nowMs)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

export function findCsrfToken(session: MonarchSession): string {
  const headerToken =
    session.headers["x-csrftoken"] ?? session.headers["X-Csrftoken"];
  if (headerToken !== undefined && headerToken !== "") {
    return headerToken;
  }
  const cookie = session.cookies.find((item) => item.name === "csrftoken");
  if (cookie !== undefined && cookie.value !== "") {
    return cookie.value;
  }
  throw new MonarchAuthExpiredError(
    "Saved Monarch session is missing csrftoken. Refresh with `bun run --cwd packages/monarch login:sync`.",
  );
}

export function validateSessionFreshness(
  session: MonarchSession,
  nowMs = Date.now(),
): {
  readonly cookieHeader: string;
  readonly csrfToken: string;
  readonly sessionExpiresAt: number | null;
} {
  const sessionCookie = findSessionCookie(session.cookies);
  if (sessionCookie === undefined || sessionCookie.value === "") {
    throw new MonarchAuthExpiredError(
      "Saved Monarch session is missing session_id cookie. Refresh with `bun run --cwd packages/monarch login:sync`.",
    );
  }
  if (sessionCookie.expires > 0 && sessionCookie.expires * 1000 <= nowMs) {
    const expiredIso = new Date(sessionCookie.expires * 1000).toISOString();
    throw new MonarchAuthExpiredError(
      `Saved Monarch session cookie expired at ${expiredIso}. Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
    );
  }

  const csrfToken = findCsrfToken(session);
  const cookieHeader = buildCookieHeader(session.cookies, nowMs);
  if (cookieHeader === "") {
    throw new MonarchAuthExpiredError(
      "Saved Monarch session has no valid cookies. Refresh with `bun run --cwd packages/monarch login:sync`.",
    );
  }

  return {
    cookieHeader,
    csrfToken,
    sessionExpiresAt: getSessionExpiryTimestampSeconds(session),
  };
}

export async function loadMonarchSessionFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<MonarchSession> {
  const sessionJson = env["MONARCH_SESSION_JSON"]?.trim();
  if (sessionJson !== undefined && sessionJson !== "") {
    return MonarchSessionSchema.parse(JSON.parse(sessionJson));
  }

  const sessionFile = env["MONARCH_SESSION_FILE"]?.trim();
  if (sessionFile === undefined || sessionFile === "") {
    throw new MonarchAuthExpiredError(
      "Neither MONARCH_SESSION_FILE nor MONARCH_SESSION_JSON is configured.",
    );
  }

  const raw = await readFile(sessionFile, "utf8");
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new MonarchAuthExpiredError(
      `Monarch session file ${sessionFile} is empty. Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
    );
  }
  return MonarchSessionSchema.parse(JSON.parse(trimmed));
}
