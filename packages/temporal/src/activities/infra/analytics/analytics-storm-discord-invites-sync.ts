import {
  StormDiscordInvitesSyncResultSchema,
  type StormDiscordInviteSnapshotInput,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import discordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import { z } from "zod";
import { log } from "#observability/log.ts";
import {
  recordAnalyticsJobOutcome,
  temporalStormDiscordInviteUses,
} from "#observability/metrics-analytics.ts";
import {
  findMissingEnv,
  postAnalyticsInternal,
  readTrimmedEnv,
  redactSecrets,
  type AnalyticsFetch,
} from "./analytics-http.ts";

const JOB_LABEL = "storm-discord-invites-sync";
const DISCORD_API_BASE = "https://discord.com/api/v10";
const REQUIRED_ENV_VARS = [
  "ANALYTICS_URL",
  "ANALYTICS_INTERNAL_TOKEN",
  "STORM_DISCORD_BOT_TOKEN",
] as const;

const DiscordInviteApiRowSchema = z.object({
  code: z.string().min(1),
  uses: z.number().int().nonnegative(),
  inviter: z.object({ username: z.string() }).optional(),
});

const DiscordInviteApiListSchema = z.array(DiscordInviteApiRowSchema);

export type StormDiscordInvitesSyncResult =
  | {
      readonly status: "skipped";
      readonly reason: "unconfigured";
      readonly missingEnv: readonly string[];
    }
  | {
      readonly status: "skipped";
      readonly reason: "missing_permissions";
      readonly httpStatus: number;
    }
  | {
      readonly status: "synced";
      readonly scope: "guild" | "channel";
      readonly inviteCount: number;
      readonly inserted: number;
      readonly duplicates: number;
    };

export type SyncStormDiscordInvitesDeps = {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetchImpl?: AnalyticsFetch | undefined;
  readonly now?: (() => Date) | undefined;
};

type ResolvedConfig = {
  readonly analyticsUrl: string;
  readonly analyticsInternalToken: string;
  readonly discordBotToken: string;
};

function resolveConfig(
  env: Readonly<Record<string, string | undefined>>,
):
  | { readonly configured: false; readonly missingEnv: readonly string[] }
  | { readonly configured: true; readonly config: ResolvedConfig } {
  const missingEnv = findMissingEnv(env, REQUIRED_ENV_VARS);
  const analyticsUrl = readTrimmedEnv(env, "ANALYTICS_URL");
  const analyticsInternalToken = readTrimmedEnv(
    env,
    "ANALYTICS_INTERNAL_TOKEN",
  );
  const discordBotToken = readTrimmedEnv(env, "STORM_DISCORD_BOT_TOKEN");
  if (
    analyticsUrl === undefined ||
    analyticsInternalToken === undefined ||
    discordBotToken === undefined ||
    missingEnv.length > 0
  ) {
    return { configured: false, missingEnv };
  }
  return {
    configured: true,
    config: { analyticsUrl, analyticsInternalToken, discordBotToken },
  };
}

function buildSurfaceIndex(): ReadonlyMap<
  string,
  { readonly surface: string; readonly category: string }
> {
  const map = new Map<
    string,
    { readonly surface: string; readonly category: string }
  >([[discordInvites.legacy.code, { surface: "legacy", category: "legacy" }]]);
  for (const [surface, entry] of Object.entries(discordInvites.surfaces)) {
    map.set(entry.code, { surface, category: entry.category });
  }
  return map;
}

async function fetchLiveDiscordInvites(
  botToken: string,
  fetchImpl: AnalyticsFetch,
): Promise<
  | { readonly ok: false; readonly httpStatus: number; readonly detail: string }
  | {
      readonly ok: true;
      readonly scope: "guild" | "channel";
      readonly rows: readonly z.infer<typeof DiscordInviteApiRowSchema>[];
    }
> {
  const headers = { Authorization: `Bot ${botToken}` };
  let scope: "guild" | "channel" = "guild";
  let response = await fetchImpl(
    `${DISCORD_API_BASE}/guilds/${discordInvites.guildId}/invites`,
    { headers },
  );
  if (response.status === 403) {
    scope = "channel";
    response = await fetchImpl(
      `${DISCORD_API_BASE}/channels/${discordInvites.defaultChannelId}/invites`,
      { headers },
    );
  }
  if (!response.ok) {
    const bodyText = await response.text();
    return {
      ok: false,
      httpStatus: response.status,
      detail: bodyText.slice(0, 300),
    };
  }
  const rows = DiscordInviteApiListSchema.parse(await response.json());
  return { ok: true, scope, rows };
}

export async function syncStormDiscordInvitesWithDeps(
  deps: SyncStormDiscordInvitesDeps = {},
): Promise<StormDiscordInvitesSyncResult> {
  const env = deps.env ?? Bun.env;
  const fetchImpl: AnalyticsFetch = deps.fetchImpl ?? fetch;
  const now = (deps.now ?? (() => new Date()))();
  const timestampSeconds = now.getTime() / 1000;

  const resolved = resolveConfig(env);
  if (!resolved.configured) {
    recordAnalyticsJobOutcome(JOB_LABEL, "skipped", timestampSeconds);
    log(
      "info",
      "Storm Discord invites sync skipped because configuration is incomplete",
      {
        module: "analytics.storm-discord-invites-sync",
        reason: "unconfigured",
        missingEnv: [...resolved.missingEnv],
      },
    );
    return {
      status: "skipped",
      reason: "unconfigured",
      missingEnv: resolved.missingEnv,
    };
  }

  const { config } = resolved;
  const secrets = [config.analyticsInternalToken, config.discordBotToken];

  try {
    const live = await fetchLiveDiscordInvites(
      config.discordBotToken,
      fetchImpl,
    );
    if (!live.ok) {
      if (live.httpStatus === 403) {
        recordAnalyticsJobOutcome(JOB_LABEL, "skipped", timestampSeconds);
        log(
          "warning",
          "Storm Discord invites sync skipped: grant Minecraft bot Manage Channels on #general or Manage Server",
          {
            module: "analytics.storm-discord-invites-sync",
            httpStatus: live.httpStatus,
          },
        );
        return {
          status: "skipped",
          reason: "missing_permissions",
          httpStatus: live.httpStatus,
        };
      }
      throw new Error(
        `Discord invites fetch failed with HTTP ${String(live.httpStatus)}: ${redactSecrets(live.detail, secrets)}`,
      );
    }

    const index = buildSurfaceIndex();
    const invites: StormDiscordInviteSnapshotInput[] = live.rows.map((row) => {
      const meta = index.get(row.code);
      const surface = meta?.surface ?? "untracked";
      const category = meta?.category ?? "external";
      temporalStormDiscordInviteUses.set(
        { surface, category, code: row.code },
        row.uses,
      );
      return {
        surface,
        category,
        code: row.code,
        uses: row.uses,
        ...(row.inviter === undefined ? {} : { inviter: row.inviter.username }),
      };
    });

    const syncResult = await postAnalyticsInternal({
      baseUrl: config.analyticsUrl,
      internalToken: config.analyticsInternalToken,
      path: "/api/v1/internal/storm-discord-invites",
      body: {
        capturedAt: now.toISOString(),
        guildId: discordInvites.guildId,
        invites,
      },
      responseSchema: StormDiscordInvitesSyncResultSchema,
      fetchImpl,
    });

    recordAnalyticsJobOutcome(JOB_LABEL, "succeeded", timestampSeconds);
    log("info", "Storm Discord invites sync succeeded", {
      module: "analytics.storm-discord-invites-sync",
      scope: live.scope,
      inviteCount: invites.length,
      inserted: syncResult.inserted,
      duplicates: syncResult.duplicates,
    });
    return {
      status: "synced",
      scope: live.scope,
      inviteCount: invites.length,
      inserted: syncResult.inserted,
      duplicates: syncResult.duplicates,
    };
  } catch (error: unknown) {
    recordAnalyticsJobOutcome(JOB_LABEL, "failed", timestampSeconds);
    const message = redactSecrets(
      error instanceof Error ? error.message : String(error),
      secrets,
    );
    log("error", "Storm Discord invites sync failed", {
      module: "analytics.storm-discord-invites-sync",
      error: message,
    });
    throw error;
  }
}

export async function syncStormDiscordInvites(): Promise<StormDiscordInvitesSyncResult> {
  return syncStormDiscordInvitesWithDeps();
}
