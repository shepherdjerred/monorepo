import type { Context, Env, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { ConsoleEnv } from "./context.ts";

const TAILNET_DOMAIN_PATTERN = /\.([^.]+\.ts\.net)$/i;
const THEME_COOKIE_NAME = "ops-theme";
const THEME_COOKIE_MAX_AGE_SECONDS = 31_536_000;

export type ServerThemePreference = "system" | "light" | "dark";

function normaliseOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function collectAllowedOrigins(
  allowedOrigins: readonly string[] | Readonly<Record<string, string>>,
): ReadonlySet<string> {
  const origins = new Set<string>();
  for (const entry of Object.values(allowedOrigins)) {
    const origin = normaliseOrigin(entry);
    if (origin !== null) origins.add(origin);
  }
  return origins;
}

/**
 * Strict read-only CORS middleware for cross-console tailnet GET endpoints
 * (such as Hub's `/api/v1/search` and `/api/v1/rail-status`):
 * - Allows ONLY `GET` and `OPTIONS`
 * - Matches `Origin` strictly against the exact `allowedOrigins` allowlist
 *   (e.g. `APP_HOSTS`)
 * - Always emits `Vary: Origin`
 * - NEVER emits `Access-Control-Allow-Credentials: true` or `*`.
 */
export function tailnetReadOnlyCors(
  allowedOrigins: readonly string[] | Readonly<Record<string, string>>,
): MiddlewareHandler<ConsoleEnv> {
  const allowed = collectAllowedOrigins(allowedOrigins);

  return async (c, next) => {
    c.header("Vary", "Origin", { append: true });
    const method = c.req.method.toUpperCase();
    const requestOrigin = c.req.header("origin");
    const isAllowedOrigin =
      requestOrigin !== undefined && allowed.has(requestOrigin);

    if (method === "OPTIONS") {
      if (!isAllowedOrigin) {
        return c.body(null, 403);
      }
      c.header("Access-Control-Allow-Origin", requestOrigin);
      c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Accept, Content-Type");
      c.header("Access-Control-Max-Age", "600");
      return c.body(null, 204);
    }

    await next();

    if (method === "GET" && isAllowedOrigin) {
      c.header("Access-Control-Allow-Origin", requestOrigin);
    }
    return;
  };
}

/**
 * Formats a server-side `Set-Cookie` header for `ops-theme` scoped to the
 * shared Tailscale tailnet domain (`*.ts.net`), preventing Safari's 7-day ITP
 * cap on client-written cookies.
 */
export function buildServerThemeCookie(options: {
  readonly theme: ServerThemePreference;
  readonly hostname: string;
  readonly secure: boolean;
}): string {
  const host = options.hostname.split(":")[0]?.trim() ?? "";
  const match = TAILNET_DOMAIN_PATTERN.exec(host);
  const domain = match?.[1]?.toLowerCase() ?? null;
  const parts = [
    options.theme === "system"
      ? `${THEME_COOKIE_NAME}=`
      : `${THEME_COOKIE_NAME}=${options.theme}`,
    ...(domain === null ? [] : [`Domain=${domain}`]),
    "Path=/",
    `Max-Age=${options.theme === "system" ? "0" : String(THEME_COOKIE_MAX_AGE_SECONDS)}`,
    "SameSite=Lax",
    ...(domain !== null || options.secure ? ["Secure"] : []),
  ];
  return parts.join("; ");
}

const ThemeSyncBodySchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
});

/** Handles `POST /api/theme` by syncing the shared tailnet `ops-theme` cookie. */
export async function handleThemeSync<E extends Env>(
  c: Context<E>,
): Promise<Response> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  const parsed = ThemeSyncBodySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "Invalid theme preference" }, 400);
  }
  const forwardedHost = c.req.header("x-forwarded-host");
  const hostHeader = c.req.header("host");
  const reqUrl = new URL(c.req.url);
  const hostname =
    forwardedHost?.split(",")[0]?.trim() ??
    hostHeader?.trim() ??
    reqUrl.hostname;
  const forwardedProto = c.req
    .header("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const secure = forwardedProto === "https" || reqUrl.protocol === "https:";
  c.header(
    "Set-Cookie",
    buildServerThemeCookie({ theme: parsed.data.theme, hostname, secure }),
  );
  return c.json({ ok: true, theme: parsed.data.theme }, 200);
}
