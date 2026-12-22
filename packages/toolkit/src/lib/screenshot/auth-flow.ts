import type { AuthFlow } from "./types.ts";

const AUTH_LOGIN_PATHS: Record<AuthFlow, string> = {
  "scout-dev-login": "/api/dev/login",
  "streambot-preview-login": "/api/auth/discord/start",
};

const AUTH_ROUTE_PREFIX: Record<AuthFlow, string> = {
  "scout-dev-login": "/app/",
  "streambot-preview-login": "/",
};

export function assertAuthRouteReachable(flow: AuthFlow, route: string): void {
  const prefix = AUTH_ROUTE_PREFIX[flow];
  if (!route.startsWith(prefix)) {
    throw new Error(
      `Route "${route}" can't be reached through the ${flow} auth flow: the login redirect only lands on paths under "${prefix}" (anything else is rewritten to "${prefix}"). Request a "${prefix}…" route.`,
    );
  }
}

export function authUrlFor(
  flow: AuthFlow,
  route: string,
  discordId: string | undefined,
): string {
  const params = new URLSearchParams({ returnTo: route });
  if (discordId !== undefined) {
    params.set("discordId", discordId);
  }
  return `${AUTH_LOGIN_PATHS[flow]}?${params.toString()}`;
}

export function stripTrailingSlash(p: string): string {
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

export type BaseCaptureOptions = {
  baseUrl: string;
  route: string;
  outPath: string;
  authFlow?: { flow: AuthFlow; discordId?: string | undefined } | undefined;
  waitForSelector?: string | undefined;
  viewport?: { width: number; height: number } | undefined;
  theme?: "light" | "dark" | undefined;
  fullPage?: boolean | undefined;
  timeoutMs?: number | undefined;
  registerCleanup?: ((cleanup: () => Promise<void>) => void) | undefined;
};
