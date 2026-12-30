import { usageAnalytics } from "@shepherdjerred/streambot/observability/product-analytics.ts";
import type { browserBugsink } from "@shepherdjerred/streambot/observability/bugsink.ts";
import type { WebAuth } from "@shepherdjerred/streambot/web/server/auth.ts";
import type { WebPlayback } from "@shepherdjerred/streambot/web/server/playback.ts";
import type { WebSession } from "@shepherdjerred/streambot/web/server/session-store.ts";

export function sessionSummary(
  auth: WebAuth,
  playback: WebPlayback,
  settings: {
    readonly bugsink: ReturnType<typeof browserBugsink>;
    readonly supportAvailable: boolean;
  },
) {
  return (request: Request, session: WebSession): Response =>
    Response.json({
      user: session.identity,
      guilds: playback.deps.bot.webGuilds(session.identity.guildIds),
      csrfToken: auth.csrfToken(request, session),
      analyticsId:
        usageAnalytics().browserAnalyticsId(session.identity.userId) ?? null,
      bugsink: settings.bugsink,
      ...(settings.supportAvailable ? { supportAvailable: true } : {}),
    });
}
