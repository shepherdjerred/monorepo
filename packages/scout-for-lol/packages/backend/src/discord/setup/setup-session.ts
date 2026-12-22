/**
 * Custom-ID parsing, region shorthand parsing, permission checks, and TTL
 * session store for Discord-native Automatic & Manual Setup (`scout-setup:`).
 */

import { PermissionFlagsBits } from "discord.js";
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
