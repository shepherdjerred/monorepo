import { describe, expect, test } from "vitest";
import { syncStormDiscordInvitesWithDeps } from "./analytics-storm-discord-invites-sync.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

describe("syncStormDiscordInvitesWithDeps", () => {
  test("skips cleanly when required env vars are missing", async () => {
    const result = await syncStormDiscordInvitesWithDeps({ env: {} });
    expect(result).toEqual({
      status: "skipped",
      reason: "unconfigured",
      missingEnv: [
        "ANALYTICS_URL",
        "ANALYTICS_INTERNAL_TOKEN",
        "STORM_DISCORD_BOT_TOKEN",
      ],
    });
  });

  test("skips cleanly with missing_permissions when both guild and channel endpoints return 403", async () => {
    const urls: string[] = [];
    const result = await syncStormDiscordInvitesWithDeps({
      env: {
        ANALYTICS_URL: "http://analytics.analytics.svc.cluster.local:7460",
        ANALYTICS_INTERNAL_TOKEN: "secret-internal-token",
        STORM_DISCORD_BOT_TOKEN: "secret-bot-token",
      },
      fetchImpl: (input) => {
        urls.push(requestUrl(input));
        return Promise.resolve(
          Response.json({ message: "Missing Permissions" }, { status: 403 }),
        );
      },
    });
    expect(result).toEqual({
      status: "skipped",
      reason: "missing_permissions",
      httpStatus: 403,
    });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/guilds/1043751242649829436/invites");
    expect(urls[1]).toContain("/channels/1043751242649829439/invites");
  });

  test("falls back to channel invites on guild 403 and posts mapped surfaces to Analytics", async () => {
    const postedBodies: unknown[] = [];
    const result = await syncStormDiscordInvitesWithDeps({
      env: {
        ANALYTICS_URL: "http://analytics.analytics.svc.cluster.local:7460",
        ANALYTICS_INTERNAL_TOKEN: "secret-internal-token",
        STORM_DISCORD_BOT_TOKEN: "secret-bot-token",
      },
      now: () => new Date("2026-12-06T12:15:00.000Z"),
      fetchImpl: (input, init) => {
        const url = requestUrl(input);
        if (url.includes("/guilds/")) {
          return Promise.resolve(new Response("forbidden", { status: 403 }));
        }
        if (url.includes("/channels/")) {
          return Promise.resolve(
            Response.json([
              {
                code: "FvDd92m4Hv",
                uses: 12,
                inviter: { username: "Minecraft" },
              },
              { code: "TvTCcWnYUT", uses: 45 },
              { code: "adhoc999", uses: 1 },
            ]),
          );
        }
        expect(url).toBe(
          "http://analytics.analytics.svc.cluster.local:7460/api/v1/internal/storm-discord-invites",
        );
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        postedBodies.push(JSON.parse(rawBody));
        return Promise.resolve(Response.json({ inserted: 3, duplicates: 0 }));
      },
    });

    expect(result).toEqual({
      status: "synced",
      scope: "channel",
      inviteCount: 3,
      inserted: 3,
      duplicates: 0,
    });
    expect(postedBodies).toEqual([
      {
        capturedAt: "2026-12-06T12:15:00.000Z",
        guildId: "1043751242649829436",
        invites: [
          {
            surface: "landing-paid",
            category: "web",
            code: "FvDd92m4Hv",
            uses: 12,
            inviter: "Minecraft",
          },
          {
            surface: "legacy",
            category: "legacy",
            code: "TvTCcWnYUT",
            uses: 45,
          },
          {
            surface: "untracked",
            category: "external",
            code: "adhoc999",
            uses: 1,
          },
        ],
      },
    ]);
  });
});
