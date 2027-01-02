import {
  subscriptionFilterQueues,
  describeSubscriptionFilters,
  type DiscordChannelId,
  type Permission,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import { CronPresets } from "@scout-for-lol/data/model/competitions/competition-cron.ts";
import { z } from "zod";

export type ManagedSubscription = {
  subscriptionId: number;
  channelId: DiscordChannelId;
  filters: SubscriptionFilterSpec | null;
  isMuted: boolean;
  player: { id: number; alias: string; discordId: string | null };
};

export type NamedChannel = { id: DiscordChannelId; name: string };

export type ManagedChannel<T extends ManagedSubscription> = {
  id: DiscordChannelId;
  label: string;
  subscriptions: T[];
};

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toString()} ${count === 1 ? one : many}`;
}

/** "#match-reports", or the id when Discord no longer names the channel. */
export function channelName(
  channels: readonly { id: string; name: string }[],
  channelId: string,
): string {
  const channel = channels.find((candidate) => candidate.id === channelId);
  return channel === undefined ? `channel ${channelId}` : `#${channel.name}`;
}

/** The channels Scout posts in, each with who it follows there. By name. */
export function followedChannels<T extends ManagedSubscription>(
  subscriptions: readonly T[],
  channels: readonly NamedChannel[],
): ManagedChannel<T>[] {
  const byChannel = new Map<DiscordChannelId, T[]>();
  for (const subscription of subscriptions) {
    const list = byChannel.get(subscription.channelId) ?? [];
    list.push(subscription);
    byChannel.set(subscription.channelId, list);
  }
  return [...byChannel.entries()]
    .map(([id, list]) => ({
      id,
      label: channelName(channels, id),
      subscriptions: list,
    }))
    .toSorted((left, right) => left.label.localeCompare(right.label));
}

/** Each followed player once, in the order first seen. */
export function followedPlayers(
  subscriptions: readonly ManagedSubscription[],
): ManagedSubscription["player"][] {
  return [
    ...new Map(
      subscriptions.map((subscription) => [
        subscription.player.id,
        subscription.player,
      ]),
    ).values(),
  ];
}

/** Which games a filter lets through: "Every game", "Ranked Solo, Clash". */
export function gamesLabel(filters: SubscriptionFilterSpec | null): string {
  const queues = subscriptionFilterQueues(filters);
  if (queues.length === 0) return "Every game";
  if (queues.toSorted().join(",") === "flex,solo") return "Ranked only";
  const named = describeSubscriptionFilters(filters);
  return `${named.charAt(0).toUpperCase()}${named.slice(1)}`;
}

/**
 * The one filter everyone in a channel shares, or `"mixed"` when they differ.
 * Order of the queues does not matter.
 */
export function channelFilters(
  subscriptions: readonly ManagedSubscription[],
): SubscriptionFilterSpec | null | "mixed" {
  const keys = new Set(
    subscriptions.map((subscription) =>
      subscriptionFilterQueues(subscription.filters).toSorted().join(","),
    ),
  );
  return keys.size > 1 ? "mixed" : (subscriptions[0]?.filters ?? null);
}

/** "9 players. Every game." */
export function channelFacts(
  subscriptions: readonly ManagedSubscription[],
): string {
  const count = plural(subscriptions.length, "player");
  if (subscriptions.length === 0) return `${count}.`;
  const filters = channelFilters(subscriptions);
  return filters === "mixed"
    ? `${count}.`
    : `${count}. ${gamesLabel(filters)}.`;
}

/**
 * "14 players, 3 channels." Scout follows every player of a server, posted
 * anywhere or not, so the players are not counted from the subscriptions.
 */
export function followingLine(
  players: number,
  subscriptions: readonly ManagedSubscription[],
): string {
  if (players === 0) return "Scout follows nobody here yet.";
  const channels = new Set(subscriptions.map((sub) => sub.channelId)).size;
  return channels === 0
    ? `${plural(players, "player")}.`
    : `${plural(players, "player")}, ${plural(channels, "channel")}.`;
}

type PresetCron = (typeof CronPresets)[number]["value"];

/** Each preset schedule in words. */
const SCHEDULE_WORDS: Readonly<Record<PresetCron, string>> = {
  "0 0 * * *": "Daily at midnight",
  "0 9 * * *": "Daily at 9am",
  "0 12 * * *": "Daily at noon",
  "0 0 * * 0": "Sundays at midnight",
  "0 0 * * 1": "Mondays at midnight",
  "0 0 1 * *": "Monthly on the 1st at midnight",
};

/** "Mondays at midnight"; a custom schedule stays as written. */
export function scheduleLabel(cron: string): string {
  const preset = CronPresets.find((entry) => entry.value === cron);
  return preset === undefined ? cron : SCHEDULE_WORDS[preset.value];
}

const DAY_MS = 86_400_000;

/** "Ends in 9 days", "Starts tomorrow", "Ended". */
export function competitionWhen(
  competition: {
    startDate: Date | string | null;
    endDate: Date | string | null;
    status: string;
  },
  nowMs: number,
): string {
  if (competition.status === "CANCELLED") return "Cancelled";
  if (competition.status === "ENDED") return "Ended";
  const target =
    competition.status === "DRAFT"
      ? competition.startDate
      : competition.endDate;
  const verb = competition.status === "DRAFT" ? "Starts" : "Ends";
  if (target === null) {
    return competition.status === "DRAFT" ? "Not started" : "Running";
  }
  const days = Math.ceil((new Date(target).getTime() - nowMs) / DAY_MS);
  return days <= 1
    ? `${verb} within a day`
    : `${verb} in ${plural(days, "day")}`;
}

const AREA_WORDS: Readonly<Record<Permission["resource"], string>> = {
  subscriptions: "subscriptions",
  players: "players",
  accounts: "Riot accounts",
  competitions: "competitions",
  reports: "reports",
  channels: "channels",
  customs: "custom games",
  audit: "history",
  roles: "access",
};

/**
 * What a hand-picked set of permissions comes to: "Can manage reports and
 * players". Areas the person can only look at are named when that is all.
 */
export function accessSummary(permissions: readonly Permission[]): string {
  const changes = permissions.filter(
    (permission) => permission.action !== "read",
  );
  const verb = changes.length > 0 ? "manage" : "see";
  const areas = [
    ...new Set(
      (changes.length > 0 ? changes : permissions).map(
        (permission) => AREA_WORDS[permission.resource],
      ),
    ),
  ];
  const [first, second] = areas;
  if (first === undefined) return "No permissions";
  if (second === undefined) return `Can ${verb} ${first}`;
  return areas.length === 2
    ? `Can ${verb} ${first} and ${second}`
    : `Can ${verb} ${first}, ${second} and ${(areas.length - 2).toString()} more`;
}

/**
 * Each action as words. The second form ends where a player's name goes, and
 * is used when the entry names one.
 */
const AUDIT_VERBS: Readonly<Record<string, readonly [string, string?]>> = {
  SUBSCRIPTION_ADD: ["added a player", "added"],
  SUBSCRIPTION_REMOVE: ["removed a player", "removed"],
  SUBSCRIPTION_ADD_CHANNEL: ["added a channel", "added a channel for"],
  SUBSCRIPTION_MOVE: ["moved posts", "moved posts for"],
  SUBSCRIPTION_SET_FILTERS: ["changed games", "changed games for"],
  SUBSCRIPTION_BULK_SET_FILTERS: ["changed games posted"],
  SUBSCRIPTION_SET_MUTED: ["muted or unmuted a player"],
  PLAYER_CREATE: ["added a player", "added"],
  PLAYER_RENAME: ["renamed a player"],
  PLAYER_DELETE: ["removed a player", "removed"],
  PLAYER_MERGE: ["merged two players"],
  PLAYER_LINK_DISCORD: ["linked Discord", "linked Discord for"],
  PLAYER_UNLINK_DISCORD: ["unlinked Discord", "unlinked Discord for"],
  ACCOUNT_ADD: ["added a Riot account", "added a Riot account for"],
  ACCOUNT_DELETE: ["removed a Riot account"],
  ACCOUNT_TRANSFER: ["moved a Riot account"],
  ACCOUNT_UPDATE: ["edited a Riot account"],
  ROLE_GRANT: ["gave access"],
  ROLE_REVOKE: ["removed access"],
  REPORT_CREATE: ["added a report"],
  REPORT_UPDATE: ["changed a report"],
  COMPETITION_CREATE: ["started a competition"],
};

/** The payload fields a sentence can use; anything else in it is ignored. */
const AuditSubjectSchema = z
  .object({
    alias: z.string().optional(),
    newAlias: z.string().optional(),
    previousAlias: z.string().optional(),
    isMuted: z.boolean().optional(),
  })
  .loose();

/** One audit entry as words after the actor's name: "added Sable". */
export function auditPhrase(action: string, payload: unknown): string {
  const parsed = AuditSubjectSchema.safeParse(payload);
  const subject = parsed.success ? parsed.data : {};
  const { alias, newAlias, previousAlias, isMuted } = subject;
  if (
    action === "PLAYER_RENAME" &&
    previousAlias !== undefined &&
    newAlias !== undefined
  ) {
    return `renamed ${previousAlias} to ${newAlias}`;
  }
  if (action === "SUBSCRIPTION_SET_MUTED" && isMuted !== undefined) {
    return `${isMuted ? "muted" : "unmuted"} ${alias ?? "a player"}`;
  }
  const [plain, naming] = AUDIT_VERBS[action] ?? [
    action.toLowerCase().replaceAll("_", " "),
  ];
  return alias === undefined || naming === undefined
    ? plain
    : `${naming} ${alias}`;
}

export type PickerChannel = {
  id: string;
  name: string;
  categoryName?: string;
};

export type ChannelGroup = {
  label: string;
  options: { value: string; label: string; keywords?: string }[];
};

/**
 * A channel picker's sections: the channels Scout already posts in, then the
 * rest under their Discord category, uncategorised ones first.
 */
export function channelGroups(
  channels: readonly PickerChannel[],
  usedIds: ReadonlySet<string>,
): ChannelGroup[] {
  const groups = new Map<string, ChannelGroup["options"]>();
  const ordered = channels.toSorted(
    (left, right) =>
      Number(!usedIds.has(left.id)) - Number(!usedIds.has(right.id)) ||
      (left.categoryName ?? "").localeCompare(right.categoryName ?? "") ||
      left.name.localeCompare(right.name),
  );
  for (const channel of ordered) {
    const label = usedIds.has(channel.id)
      ? "Scout posts here"
      : (channel.categoryName ?? "Other channels");
    const options = groups.get(label) ?? [];
    options.push({
      value: channel.id,
      label: `#${channel.name}`,
      ...(channel.categoryName === undefined
        ? {}
        : { keywords: channel.categoryName }),
    });
    groups.set(label, options);
  }
  return [...groups.entries()].map(([label, options]) => ({ label, options }));
}

export type ChannelAddResult = {
  channelId: DiscordChannelId;
  alias: string;
  /** "every-game": posting there, but the chosen games could not be set. */
  outcome: "added" | "already" | "every-game" | "failed";
  /** Why it failed. */
  reason?: string;
};

export type ChannelAddLine = {
  channelId: DiscordChannelId;
  failed: boolean;
  text: string;
};

function joined(names: readonly string[]): string {
  const last = names.at(-1) ?? "";
  return names.length < 2
    ? last
    : `${names.slice(0, -1).join(", ")} and ${last}`;
}

export type ChannelPair = { channelId: DiscordChannelId; alias: string };

/** The picks still to send: whatever has not already taken. */
export function pendingPairs(
  channelIds: readonly DiscordChannelId[],
  aliases: readonly string[],
  results: readonly ChannelAddResult[],
): ChannelPair[] {
  return channelIds.flatMap((channelId) =>
    aliases
      .filter(
        (alias) =>
          !results.some(
            (result) =>
              result.outcome !== "failed" &&
              result.channelId === channelId &&
              result.alias === alias,
          ),
      )
      .map((alias) => ({ channelId, alias })),
  );
}

/** What happened in each channel, when several were picked at once. */
export function channelAddLines(
  results: readonly ChannelAddResult[],
  channels: readonly { id: string; name: string }[],
): ChannelAddLine[] {
  const ids = [...new Set(results.map((result) => result.channelId))];
  return ids.map((channelId) => {
    const here = results.filter((result) => result.channelId === channelId);
    const aliases = (outcome: ChannelAddResult["outcome"]) =>
      here
        .filter((result) => result.outcome === outcome)
        .map((result) => result.alias);
    const added = aliases("added");
    const already = aliases("already");
    const failed = here.filter((result) => result.outcome === "failed");
    const everyGame = here.filter((result) => result.outcome === "every-game");
    const parts = [
      ...(added.length === 0 ? [] : [`added ${joined(added)}`]),
      ...(already.length === 0 ? [] : [`${joined(already)} already there`]),
      ...everyGame.map(
        (result) =>
          `added ${result.alias}, but every game will be posted${result.reason === undefined ? "" : ` (${result.reason})`}`,
      ),
      ...failed.map(
        (result) =>
          `${result.alias} not added${result.reason === undefined ? "" : ` (${result.reason})`}`,
      ),
    ];
    return {
      channelId,
      failed: failed.length + everyGame.length > 0,
      text: `${channelName(channels, channelId)}: ${parts.join(", ")}`,
    };
  });
}
