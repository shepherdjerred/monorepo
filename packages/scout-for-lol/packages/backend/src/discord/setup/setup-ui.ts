/**
 * UI builders, custom-ID parsing, region shorthand parsing, and TTL session
 * store for Discord-native Automatic & Manual Setup (`scout-setup:` namespace).
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import {
  QueueTypeSchema,
  RegionSchema,
  type DiscordAccountId,
  type DiscordChannelId,
  type DiscordGuildId,
  type LeaguePuuid,
  type QueueType,
  type Region,
  type SubscriptionFilterSpec,
} from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";
import type { SocialGraphSuggestion } from "#src/lib/teammates/social-graph.ts";

export const SETUP_CUSTOM_ID_NAMESPACE = "scout-setup";
export const SETUP_CUSTOM_ID_VERSION = "1";
const MAX_CUSTOM_ID_LENGTH = 100;
export const SETUP_SESSION_TTL_MS = 15 * 60 * 1000;
export const MAX_DISCORD_SELECT_OPTIONS = 25;

export type SetupCustomIdAction =
  | "auto"
  | "manual"
  | "modal-auto"
  | "modal-manual"
  | "select"
  | "scan"
  | "toggle-aram"
  | "done";

export function formatSetupCustomId(action: SetupCustomIdAction): string {
  const id = [SETUP_CUSTOM_ID_NAMESPACE, SETUP_CUSTOM_ID_VERSION, action].join(
    ":",
  );
  if (id.length > MAX_CUSTOM_ID_LENGTH) {
    throw new Error(
      `Setup custom ID exceeds Discord's ${MAX_CUSTOM_ID_LENGTH.toString()} character limit`,
    );
  }
  return id;
}

export function isSetupCustomId(raw: string): boolean {
  return raw.startsWith(`${SETUP_CUSTOM_ID_NAMESPACE}:`);
}

export function parseSetupCustomId(
  raw: string,
): SetupCustomIdAction | undefined {
  const segments = raw.split(":");
  if (segments.length !== 3) return;
  const [namespace, version, action] = segments;
  if (
    namespace !== SETUP_CUSTOM_ID_NAMESPACE ||
    version !== SETUP_CUSTOM_ID_VERSION ||
    action === undefined
  ) {
    return;
  }
  switch (action) {
    case "auto":
    case "manual":
    case "modal-auto":
    case "modal-manual":
    case "select":
    case "scan":
    case "toggle-aram":
    case "done":
      return action;
    default:
      return;
  }
}

const REGION_SHORTHANDS: Readonly<Record<string, Region>> = {
  EUW: "EU_WEST",
  EUW1: "EU_WEST",
  NA: "AMERICA_NORTH",
  NA1: "AMERICA_NORTH",
  EUNE: "EU_EAST",
  EUN1: "EU_EAST",
  EUE: "EU_EAST",
  KR: "KOREA",
  BR: "BRAZIL",
  BR1: "BRAZIL",
  LAN: "LAT_NORTH",
  LA1: "LAT_NORTH",
  LAS: "LAT_SOUTH",
  LA2: "LAT_SOUTH",
  OCE: "OCEANIA",
  OC1: "OCEANIA",
  JP: "JAPAN",
  JP1: "JAPAN",
  SG: "SINGAPORE",
  SG2: "SINGAPORE",
  SEA: "SINGAPORE",
  RU: "RUSSIA",
  TR: "TURKEY",
  TR1: "TURKEY",
  VN: "VIETNAM",
  VN2: "VIETNAM",
  TW: "TAIWAN",
  TW2: "TAIWAN",
  PBE: "PBE",
  PBE1: "PBE",
};

const REGION_SHORT_LABELS: Readonly<Record<Region, string>> = {
  AMERICA_NORTH: "NA",
  EU_WEST: "EUW",
  EU_EAST: "EUNE",
  KOREA: "KR",
  JAPAN: "JP",
  BRAZIL: "BR",
  LAT_NORTH: "LAN",
  LAT_SOUTH: "LAS",
  OCEANIA: "OCE",
  TURKEY: "TR",
  RUSSIA: "RU",
  VIETNAM: "VN",
  TAIWAN: "TW",
  SINGAPORE: "SG",
  PBE: "PBE",
};

/**
 * Parse either a friendly shorthand (`EUW`, `NA`, `EUNE`, `KR`, `BR`, …) or an
 * exact `RegionSchema` value (`EU_WEST`, `AMERICA_NORTH`, …).
 */
export function parseFriendlyRegion(raw: string): Region | null {
  const normalized = raw
    .trim()
    .toUpperCase()
    .replaceAll(/[\s-]+/gu, "_");
  if (normalized.length === 0) return null;
  const shorthand = REGION_SHORTHANDS[normalized];
  if (shorthand !== undefined) return shorthand;
  const parsed = RegionSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

export function regionShortLabel(region: Region): string {
  return REGION_SHORT_LABELS[region];
}

const ARAM_QUEUES = new Set<QueueType>([
  "aram",
  "aram mayhem",
  "classic aram mayhem",
  "aram clash",
]);

/** Build a SubscriptionFilterSpec allowing every queue except ARAM variants. */
export function buildExcludeAramFilters(): SubscriptionFilterSpec {
  return {
    version: 1,
    filters: [
      {
        type: "queue",
        queues: QueueTypeSchema.options.filter(
          (queue) => !ARAM_QUEUES.has(queue),
        ),
      },
    ],
  };
}

export function subscriptionsDashboardUrl(
  guildId: string | null | undefined,
): string {
  const origin = (
    configuration.webAppOrigin ?? "https://scout-for-lol.com"
  ).replace(/\/$/u, "");
  if (guildId === null || guildId === undefined || guildId.trim() === "") {
    return `${origin}/app/`;
  }
  return `${origin}/app/g/${guildId}/subscriptions`;
}

/**
 * Build the welcome / `/setup` button row:
 * `[⚡ Automatic Setup]` (Primary), `[🛠️ Manual Setup]` (Secondary), and
 * `[Open Web Dashboard]` (Link).
 */
export function buildWelcomeComponents(
  guildId: string | null | undefined,
): ActionRowBuilder<ButtonBuilder>[] {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("auto"))
      .setLabel("⚡ Automatic Setup")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("manual"))
      .setLabel("🛠️ Manual Setup")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setLabel("Open Web Dashboard")
      .setStyle(ButtonStyle.Link)
      .setURL(subscriptionsDashboardUrl(guildId)),
  );
  return [row];
}

function buildRiotIdAndRegionLabels(): [LabelBuilder, LabelBuilder] {
  const riotIdInput = new TextInputBuilder()
    .setCustomId("riotId")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Faker#KR1")
    .setRequired(true)
    .setMaxLength(100);
  const regionInput = new TextInputBuilder()
    .setCustomId("region")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("NA, EUW, EUNE, KR, BR...")
    .setRequired(true)
    .setMaxLength(32);

  return [
    new LabelBuilder()
      .setLabel("Riot ID (Name#TAG)")
      .setTextInputComponent(riotIdInput),
    new LabelBuilder()
      .setLabel("Region (e.g. EUW, NA, EUNE, KR, BR)")
      .setTextInputComponent(regionInput),
  ];
}

export function buildAutoSetupModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(formatSetupCustomId("modal-auto"))
    .setTitle("Automatic Setup")
    .addLabelComponents(...buildRiotIdAndRegionLabels());
}

export function buildManualSetupModal(): ModalBuilder {
  const aliasInput = new TextInputBuilder()
    .setCustomId("alias")
    .setStyle(TextInputStyle.Short)
    .setPlaceholder("Leave blank to use Riot game name")
    .setRequired(false)
    .setMaxLength(100);

  return new ModalBuilder()
    .setCustomId(formatSetupCustomId("modal-manual"))
    .setTitle("Manual Setup")
    .addLabelComponents(
      ...buildRiotIdAndRegionLabels(),
      new LabelBuilder()
        .setLabel("Alias (optional)")
        .setTextInputComponent(aliasInput),
    );
}

export type SetupSeedAccount = {
  puuid: LeaguePuuid;
  region: Region;
  alias: string;
};

export type SetupSession = {
  guildId: DiscordGuildId;
  userId: DiscordAccountId;
  channelId: DiscordChannelId;
  seedAccounts: SetupSeedAccount[];
  unscannedSeeds: SetupSeedAccount[];
  seenMatchIds: string[];
  excludeAram: boolean;
  addedAliases: string[];
  lastSuggestions: SocialGraphSuggestion[];
  expiresAt: number;
};

export type SetupSessionStore = {
  get: (guildId: string, userId: string) => SetupSession | undefined;
  set: (session: SetupSession) => void;
  delete: (guildId: string, userId: string) => void;
  clear: () => void;
};

function sessionKey(guildId: string, userId: string): string {
  return `${guildId}:${userId}`;
}

export function createSetupSessionStore(opts?: {
  ttlMs?: number;
  now?: () => number;
}): SetupSessionStore {
  const ttlMs = opts?.ttlMs ?? SETUP_SESSION_TTL_MS;
  const now = opts?.now ?? Date.now;
  const sessions = new Map<string, SetupSession>();

  function pruneExpired(): void {
    const current = now();
    for (const [key, session] of sessions.entries()) {
      if (session.expiresAt <= current) {
        sessions.delete(key);
      }
    }
  }

  return {
    get(guildId, userId) {
      const key = sessionKey(guildId, userId);
      const hit = sessions.get(key);
      if (hit === undefined) return;
      if (hit.expiresAt <= now()) {
        sessions.delete(key);
        return;
      }
      hit.expiresAt = now() + ttlMs;
      return hit;
    },
    set(session) {
      pruneExpired();
      sessions.set(sessionKey(session.guildId, session.userId), {
        ...session,
        expiresAt: now() + ttlMs,
      });
    },
    delete(guildId, userId) {
      sessions.delete(sessionKey(guildId, userId));
    },
    clear() {
      sessions.clear();
    },
  };
}

export type PermissionContainer = {
  has: (permission: bigint) => boolean;
};

/**
 * Setup permission gate: allow Administrator, ManageGuild, or ManageChannels.
 */
export function hasSetupPermission(
  memberPermissions: PermissionContainer | null | undefined,
): boolean {
  if (memberPermissions === null || memberPermissions === undefined) {
    return false;
  }
  return (
    memberPermissions.has(PermissionFlagsBits.Administrator) ||
    memberPermissions.has(PermissionFlagsBits.ManageGuild) ||
    memberPermissions.has(PermissionFlagsBits.ManageChannels)
  );
}

function truncateLabel(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function buildSuggestionResponsePayload(
  session: SetupSession,
  statusLine: string,
): {
  content: string;
  components: (
    | ActionRowBuilder<StringSelectMenuBuilder>
    | ActionRowBuilder<ButtonBuilder>
  )[];
} {
  const trackedList =
    session.addedAliases.length > 0
      ? `**Tracking in <#${session.channelId}>:** ${session.addedAliases.join(", ")}`
      : `**Channel:** <#${session.channelId}>`;
  const aramStatus = session.excludeAram
    ? "ARAM / ARAM Mayhem excluded"
    : "All queues included";
  const scannedInfo = `Scanned ${session.seenMatchIds.length.toString()} match${session.seenMatchIds.length === 1 ? "" : "es"}`;

  const suggestions = session.lastSuggestions.slice(
    0,
    MAX_DISCORD_SELECT_OPTIONS,
  );
  const components: (
    | ActionRowBuilder<StringSelectMenuBuilder>
    | ActionRowBuilder<ButtonBuilder>
  )[] = [];

  if (suggestions.length > 0) {
    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(formatSetupCustomId("select"))
      .setPlaceholder("Select teammates to track in this channel...")
      .setMinValues(1)
      .setMaxValues(suggestions.length)
      .addOptions(
        suggestions.map((suggestion) => {
          const gamesLabel =
            suggestion.gamesTogether === 1
              ? "1 game together"
              : `${suggestion.gamesTogether.toString()} games together`;
          const mutualSuffix =
            suggestion.sharedWithCount > 1
              ? ` · ${suggestion.sharedWithCount.toString()} friends`
              : "";
          const desc = `${gamesLabel}${mutualSuffix} · ${regionShortLabel(suggestion.region)}`;
          return new StringSelectMenuOptionBuilder()
            .setLabel(truncateLabel(suggestion.riotId, 100))
            .setValue(suggestion.puuid)
            .setDescription(truncateLabel(desc, 100));
        }),
      );
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu),
    );
  }

  const scanLabel =
    session.unscannedSeeds.length > 0
      ? `🔍 Scan Added Friends' Games (${session.unscannedSeeds.length.toString()})`
      : "🔍 Scan Friends' Games";

  const buttonRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("scan"))
      .setLabel(scanLabel)
      .setStyle(
        session.unscannedSeeds.length > 0
          ? ButtonStyle.Primary
          : ButtonStyle.Secondary,
      ),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("toggle-aram"))
      .setLabel(
        session.excludeAram ? "🚫 Exclude ARAM: ON" : "🚫 Exclude ARAM: OFF",
      )
      .setStyle(
        session.excludeAram ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
    new ButtonBuilder()
      .setCustomId(formatSetupCustomId("done"))
      .setLabel("✅ Done")
      .setStyle(ButtonStyle.Success),
  );
  components.push(buttonRow);

  const guidance =
    suggestions.length > 0
      ? "Pick teammates from the menu below to track them, then click **Scan Added Friends' Games** to discover more of your squad."
      : "No untracked teammates found in the scanned matches. Click **Done** or add more players on the web dashboard.";

  const content = [
    statusLine,
    `${trackedList} · ${aramStatus} · ${scannedInfo}`,
    "",
    guidance,
  ].join("\n");

  return { content, components };
}
