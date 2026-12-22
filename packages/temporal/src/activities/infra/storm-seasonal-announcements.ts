import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import discordInvites from "@shepherdjerred/the-storm/promotion/discord-invites.json" with { type: "json" };
import { z } from "zod";
import {
  StormSeasonalCalendar,
  dueAnnouncements,
  stormSeasonalDate,
  type SeasonalAnnouncement,
} from "#shared/storm-seasonal-calendar.ts";
import { stormSeasonalAnnouncementsEnabled } from "#config/storm-seasonal-announcements.ts";

const Snowflake = z.string().regex(/^\d{17,20}$/);
const Destination = z.object({ announcementsChannelId: Snowflake });
const DiscordReceipt = z.object({ id: Snowflake, channel_id: Snowflake });
const DISCORD_CONTENT_LIMIT = 2000;

export type StormSeasonalDiscordAnnouncement = Pick<
  SeasonalAnnouncement,
  "eventId" | "year" | "kind" | "discord"
> & {
  readonly discordImages?: readonly string[];
  readonly images?: readonly string[];
  readonly forumUrl?: string;
};

function formatDiscordContent(text: string, forumUrl?: string): string {
  const trimmedUrl = forumUrl?.trim();
  if (
    trimmedUrl === undefined ||
    trimmedUrl === "" ||
    text.includes(trimmedUrl)
  ) {
    return text.slice(0, DISCORD_CONTENT_LIMIT);
  }
  const suffix = `\n\nFull details: ${trimmedUrl}`;
  if (text.length + suffix.length <= DISCORD_CONTENT_LIMIT) {
    return `${text}${suffix}`;
  }
  const maxBaseLength = Math.max(0, DISCORD_CONTENT_LIMIT - suffix.length - 1);
  return `${text.slice(0, maxBaseLength).trimEnd()}…${suffix}`.slice(
    0,
    DISCORD_CONTENT_LIMIT,
  );
}

export async function planStormSeasonalAnnouncements(day: string) {
  const date = z.iso.date().safeParse(day);
  if (!date.success) {
    throw ApplicationFailure.nonRetryable(
      "Provide dryRun as a calendar date in YYYY-MM-DD format",
      "InvalidSeasonalCalendarInput",
    );
  }
  const source = new URL(
    import.meta
      .resolve("@shepherdjerred/the-storm/server/owned/plugins/TheStorm/seasonal.yml"),
  );
  const yaml = Bun.YAML.parse(await Bun.file(source).text());
  return dueAnnouncements(StormSeasonalCalendar.parse(yaml), date.data);
}

function discordDestination() {
  const parsed = Destination.safeParse(discordInvites);
  if (!parsed.success) {
    throw ApplicationFailure.nonRetryable(
      "The Storm's dedicated seasonal announcements channel is missing or invalid",
    );
  }
  const token = Bun.env["STORM_DISCORD_BOT_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw ApplicationFailure.nonRetryable(
      "STORM_DISCORD_BOT_TOKEN is required to publish seasonal announcements",
    );
  }
  return { channel: parsed.data.announcementsChannelId, token };
}

async function prepareStormSeasonalAnnouncements(scheduledAt: string) {
  // Workflow replays use a synthetic namespace, so check the live Activity
  // namespace before authorizing publication.
  if (Context.current().info.namespace !== "prod") {
    throw ApplicationFailure.nonRetryable(
      "Seasonal announcements can only be published from production",
      "InvalidSeasonalCalendarNamespace",
    );
  }
  const day = stormSeasonalDate(new Date(scheduledAt));
  if (day !== stormSeasonalDate(new Date())) {
    return { status: "expired" as const, day };
  }
  if (!(await stormSeasonalAnnouncementsEnabled())) {
    return { status: "disabled" as const, day };
  }
  const announcements = await planStormSeasonalAnnouncements(day);
  if (announcements.length > 0) discordDestination();
  return { status: "ready" as const, day, announcements };
}

export async function sendStormSeasonalDiscord(
  announcement: StormSeasonalDiscordAnnouncement,
  channel: string,
  token: string,
  fetchMessage: (
    url: string,
    request: RequestInit,
  ) => Promise<Response> = fetch,
): Promise<string> {
  // Discord permits a 25-character nonce and deduplicates for a few minutes.
  // The Workflow bounds the Activity's entire retry window to two minutes.
  const nonce = createHash("sha256")
    .update(
      `storm-seasonal:${announcement.eventId}:${String(announcement.year)}:${announcement.kind}`,
    )
    .digest("base64url")
    .slice(0, 25);
  const images = announcement.images ?? announcement.discordImages ?? [];
  const payload = {
    content: formatDiscordContent(announcement.discord, announcement.forumUrl),
    nonce,
    enforce_nonce: true,
    allowed_mentions: { parse: [] },
    ...(images.length > 0
      ? { embeds: images.map((url) => ({ image: { url } })) }
      : {}),
  };
  const response = await fetchMessage(
    `https://discord.com/api/v10/channels/${Snowflake.parse(channel)}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    const message = `Discord rejected the seasonal announcement (HTTP ${String(response.status)})`;
    throw ApplicationFailure.create({
      message,
      type: "SeasonalDiscordPostFailed",
      nonRetryable: response.status !== 429 && response.status < 500,
    });
  }
  const receipt = DiscordReceipt.parse(await response.json());
  if (receipt.channel_id !== channel) {
    throw ApplicationFailure.nonRetryable(
      "Discord returned a receipt for a different seasonal announcements channel",
    );
  }
  return receipt.id;
}

export const stormSeasonalAnnouncementActivities = {
  planStormSeasonalAnnouncements,
  prepareStormSeasonalAnnouncements,
  publishStormSeasonalDiscord: async (
    announcement: SeasonalAnnouncement & { readonly forumUrl?: string },
  ) => {
    const { channel, token } = discordDestination();
    return sendStormSeasonalDiscord(announcement, channel, token);
  },
};

export type StormSeasonalAnnouncementActivities =
  typeof stormSeasonalAnnouncementActivities;
