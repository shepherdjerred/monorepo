import type { GlitterBotPersona } from "./schema.ts";

const COLOR_CODE_REGEX = /\^\d/gu;
const CONTROL_CHAR_REGEX = /\p{Cc}/gu;
const CHAT_LINE_REGEX =
  /^\s*\d+:\d+\s+(say|sayteam);([^;]*);(\d+);([^;]+);(.*)$/u;
const KILL_LINE_REGEX =
  /^\s*\d+:\d+\s+K;([^;]*);(\d+);([^;]*);([^;]+);([^;]*);(\d+);([^;]*);([^;]+);([^;]+);(\d+);([^;]+);(.*)$/u;
const JOIN_LINE_REGEX = /^\s*\d+:\d+\s+J;([^;]*);(\d+);(.*)$/u;

export type ChatLogEvent = {
  kind: "chat";
  channel: "say" | "sayteam";
  guid: string;
  clientNum: number;
  playerName: string;
  message: string;
  isBot: boolean;
};

export type KillLogEvent = {
  kind: "kill";
  victimGuid: string;
  victimClientNum: number;
  victimTeam: string;
  victimName: string;
  attackerGuid: string;
  attackerClientNum: number;
  attackerTeam: string;
  attackerName: string;
  weapon: string;
  damage: number;
  meansOfDeath: string;
  hitLocation: string;
  victimIsBot: boolean;
  attackerIsBot: boolean;
};

export type JoinLogEvent = {
  kind: "join";
  guid: string;
  clientNum: number;
  playerName: string;
  isBot: boolean;
};

export type OtherLogEvent = {
  kind: "other";
  raw: string;
};

export type ParsedLogEvent =
  | ChatLogEvent
  | KillLogEvent
  | JoinLogEvent
  | OtherLogEvent;

export function stripIw4xColors(text: string): string {
  return text
    .replaceAll(COLOR_CODE_REGEX, "")
    .replaceAll(CONTROL_CHAR_REGEX, "");
}

function isBotGuid(guid: string): boolean {
  return guid.trim().toLocaleLowerCase().startsWith("bot");
}

function parseChatEvent(match: RegExpExecArray): ChatLogEvent {
  const channel = match[1] === "sayteam" ? "sayteam" : "say";
  const guid = match[2] ?? "";
  const clientNum = Number.parseInt(match[3] ?? "0", 10);
  const playerName = stripIw4xColors(match[4] ?? "").trim();
  const message = stripIw4xColors(match[5] ?? "").trim();

  return {
    kind: "chat",
    channel,
    guid,
    clientNum,
    playerName,
    message,
    isBot: isBotGuid(guid),
  };
}

function parseKillEvent(match: RegExpExecArray): KillLogEvent {
  const victimGuid = match[1] ?? "";
  const victimClientNum = Number.parseInt(match[2] ?? "0", 10);
  const victimTeam = match[3] ?? "";
  const victimName = stripIw4xColors(match[4] ?? "").trim();
  const attackerGuid = match[5] ?? "";
  const attackerClientNum = Number.parseInt(match[6] ?? "0", 10);
  const attackerTeam = match[7] ?? "";
  const attackerName = stripIw4xColors(match[8] ?? "").trim();
  const weapon = match[9] ?? "";
  const damage = Number.parseInt(match[10] ?? "0", 10);
  const meansOfDeath = match[11] ?? "";
  const hitLocation = (match[12] ?? "").trim();

  return {
    kind: "kill",
    victimGuid,
    victimClientNum,
    victimTeam,
    victimName,
    attackerGuid,
    attackerClientNum,
    attackerTeam,
    attackerName,
    weapon,
    damage,
    meansOfDeath,
    hitLocation,
    victimIsBot: isBotGuid(victimGuid),
    attackerIsBot: isBotGuid(attackerGuid),
  };
}

function parseJoinEvent(match: RegExpExecArray): JoinLogEvent {
  const guid = match[1] ?? "";
  const clientNum = Number.parseInt(match[2] ?? "0", 10);
  const playerName = stripIw4xColors(match[3] ?? "").trim();

  return {
    kind: "join",
    guid,
    clientNum,
    playerName,
    isBot: isBotGuid(guid),
  };
}

export function parseGamesLogLine(line: string): ParsedLogEvent {
  const trimmedLine = line.replace(/\r$/u, "");

  const chatMatch = CHAT_LINE_REGEX.exec(trimmedLine);
  if (chatMatch !== null) {
    return parseChatEvent(chatMatch);
  }

  const killMatch = KILL_LINE_REGEX.exec(trimmedLine);
  if (killMatch !== null) {
    return parseKillEvent(killMatch);
  }

  const joinMatch = JOIN_LINE_REGEX.exec(trimmedLine);
  return joinMatch === null
    ? { kind: "other", raw: trimmedLine }
    : parseJoinEvent(joinMatch);
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function aliasMatchesText(lowerText: string, alias: string): boolean {
  const cleanAlias = alias.trim().toLocaleLowerCase();
  if (cleanAlias.length === 0) {
    return false;
  }
  const pattern = new RegExp(
    `(^|[^a-z0-9])${escapeRegExp(cleanAlias)}([^a-z0-9]|$)`,
    "u",
  );
  return pattern.test(lowerText);
}

function filterEligiblePersonas(
  personas: readonly GlitterBotPersona[],
  activeBotNames?: ReadonlySet<string>,
): readonly GlitterBotPersona[] {
  if (activeBotNames === undefined || activeBotNames.size === 0) {
    return personas;
  }
  const activeLower = new Set<string>();
  for (const name of activeBotNames) {
    activeLower.add(stripIw4xColors(name).trim().toLocaleLowerCase());
  }
  return personas.filter((persona) =>
    activeLower.has(persona.botName.toLocaleLowerCase()),
  );
}

function findLongestMentionedPersona(
  lowerText: string,
  eligible: readonly GlitterBotPersona[],
): GlitterBotPersona | undefined {
  let bestPersona: GlitterBotPersona | undefined;
  let bestLength = 0;

  for (const persona of eligible) {
    const candidates = [persona.botName, persona.id, ...persona.aliases];
    for (const alias of candidates) {
      const len = alias.trim().length;
      if (len > bestLength && aliasMatchesText(lowerText, alias)) {
        bestPersona = persona;
        bestLength = len;
      }
    }
  }

  return bestPersona;
}

/**
 * Selects which bot persona should reply to an incoming chat message.
 * Prioritizes explicit name/alias mentions (longest alias match wins),
 * then falls back to an active bot.
 */
export function selectRespondingBot(
  text: string,
  personas: readonly GlitterBotPersona[],
  activeBotNames?: ReadonlySet<string>,
): GlitterBotPersona | undefined {
  const eligible = filterEligiblePersonas(personas, activeBotNames);
  if (eligible.length === 0) {
    return undefined;
  }

  const lowerText = stripIw4xColors(text).toLocaleLowerCase();
  const mentioned = findLongestMentionedPersona(lowerText, eligible);
  if (mentioned !== undefined) {
    return mentioned;
  }

  const fallbackIndex = Math.floor(Math.random() * eligible.length);
  return eligible[fallbackIndex];
}

export type RateLimiterOptions = {
  perUserMs: number;
  globalMs: number;
  now?: () => number;
};

export type RateLimiter = {
  canSend: (userKey: string) => boolean;
  recordSend: (userKey: string) => void;
  tryAcquire: (userKey: string) => boolean;
};

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const getNow = options.now ?? (() => Date.now());
  const lastByUser = new Map<string, number>();
  let lastGlobal = Number.NEGATIVE_INFINITY;

  const canSend = (userKey: string): boolean => {
    const now = getNow();
    if (now - lastGlobal < options.globalMs) {
      return false;
    }
    const normalizedKey = userKey.trim().toLocaleLowerCase();
    const lastUser = lastByUser.get(normalizedKey);
    if (lastUser !== undefined && now - lastUser < options.perUserMs) {
      return false;
    }
    return true;
  };

  const recordSend = (userKey: string): void => {
    const now = getNow();
    lastGlobal = now;
    lastByUser.set(userKey.trim().toLocaleLowerCase(), now);
  };

  const tryAcquire = (userKey: string): boolean => {
    if (!canSend(userKey)) {
      return false;
    }
    recordSend(userKey);
    return true;
  };

  return { canSend, recordSend, tryAcquire };
}
