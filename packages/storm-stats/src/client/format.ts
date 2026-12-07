import {
  ARENA_LABELS,
  MODE_LABELS,
  WORLD_LABELS,
  type ActivityGroup,
  type BounceCategory,
  type CombatKind,
  type EndReason,
  type GameMode,
  type Platform,
  type WorldBucket,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

const INT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const ONE_DEC_FORMAT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const TWO_DEC_FORMAT = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const COMPACT_FORMAT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const PACIFIC_DATE_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const PACIFIC_SHORT_DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
});

export function formatInt(value: number): string {
  return INT_FORMAT.format(Math.round(value));
}

/** A whole count with its noun, pluralised: "1 player", "3 players". */
export function formatCount(
  value: number,
  singular: string,
  plural = `${singular}s`,
): string {
  const rounded = Math.round(value);
  return `${INT_FORMAT.format(rounded)} ${rounded === 1 ? singular : plural}`;
}

export function formatCompact(value: number): string {
  return COMPACT_FORMAT.format(value);
}

export function formatDecimal(value: number, digits: 1 | 2 = 1): string {
  return digits === 2
    ? TWO_DEC_FORMAT.format(value)
    : ONE_DEC_FORMAT.format(value);
}

export function formatHours(hours: number): string {
  if (hours === 0) {
    return "0.0h";
  }
  if (hours < 0.1) {
    return `${String(Math.max(1, Math.round(hours * 60)))}m`;
  }
  return hours >= 100
    ? `${INT_FORMAT.format(Math.round(hours))}h`
    : `${ONE_DEC_FORMAT.format(hours)}h`;
}

export function formatMinutes(minutes: number): string {
  if (minutes < 1) {
    return `${String(Math.round(minutes * 60))}s`;
  }
  if (minutes < 60) {
    return `${String(Math.round(minutes))}m`;
  }
  const wholeHours = Math.trunc(minutes / 60);
  const remMinutes = Math.round(minutes % 60);
  return remMinutes === 0
    ? `${String(wholeHours)}h`
    : `${String(wholeHours)}h ${String(remMinutes)}m`;
}

export function formatDurationMs(ms: number): string {
  if (ms <= 0) {
    return "0m";
  }
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) {
    return `${String(totalSeconds)}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    const secs = totalSeconds % 60;
    return secs === 0
      ? `${String(totalMinutes)}m`
      : `${String(totalMinutes)}m ${String(secs)}s`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (totalHours < 48) {
    return mins === 0
      ? `${String(totalHours)}h`
      : `${String(totalHours)}h ${String(mins)}m`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours === 0
    ? `${String(days)}d`
    : `${String(days)}d ${String(remHours)}h`;
}

export function formatPercent(value: number, digits: 0 | 1 = 1): string {
  return digits === 0
    ? `${String(Math.round(value))}%`
    : `${ONE_DEC_FORMAT.format(value)}%`;
}

export function formatActiveRatio(
  activeMs: number,
  connectedMs: number,
): number {
  return connectedMs <= 0
    ? 0
    : Math.min(100, Math.max(0, (activeMs / connectedMs) * 100));
}

export function formatPing(pingMs: number | null): string {
  return pingMs === null ? "—" : `${String(pingMs)} ms`;
}

export function formatKdr(kills: number, deaths: number): string {
  return deaths <= 0
    ? TWO_DEC_FORMAT.format(kills)
    : TWO_DEC_FORMAT.format(kills / deaths);
}

export function formatDateTime(iso: string | null): string {
  if (iso === null) {
    return "—";
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed)
    ? iso
    : `${PACIFIC_DATE_TIME.format(new Date(parsed))} PT`;
}

export function formatCalendarDayLabel(dayIso: string): string {
  const parsed = Date.parse(`${dayIso}T12:00:00Z`);
  return Number.isNaN(parsed)
    ? dayIso
    : PACIFIC_SHORT_DATE.format(new Date(parsed));
}

export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  const targetMs = Date.parse(iso);
  if (Number.isNaN(targetMs)) {
    return iso;
  }
  const diffSeconds = Math.round((nowMs - targetMs) / 1000);
  if (diffSeconds < 45) {
    return "just now";
  }
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `${String(diffMinutes)}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${String(diffHours)}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) {
    return `${String(diffDays)}d ago`;
  }
  const diffMonths = Math.floor(diffDays / 30);
  return diffMonths < 12
    ? `${String(diffMonths)}mo ago`
    : `${String(Math.floor(diffDays / 365))}y ago`;
}

export function formatPlatform(platform: Platform, version?: string): string {
  const base = platform === "java" ? "Java" : "Bedrock";
  // TheStorm reports Bedrock clients whose version Geyser cannot resolve as
  // the literal "bedrock" (ProtocolVersions.clientVersion).
  return version === undefined ||
    version === platform ||
    version.trim().length === 0
    ? base
    : `${base} ${version}`;
}

const TRACK_ROMAN_NUMERALS: Readonly<Record<number, string>> = {
  1: "I",
  2: "II",
  3: "III",
  4: "IV",
  5: "V",
};

export function formatWorldLabel(world: WorldBucket): string {
  return WORLD_LABELS[world];
}

export function formatModeLabel(mode: GameMode): string {
  return MODE_LABELS[mode];
}

/**
 * "World · Mode", collapsed to one label where the world is named after its
 * mode (Mob Arena, Search and Destroy, Creative).
 */
export function formatWorldMode(world: WorldBucket, mode: GameMode): string {
  const worldLabel = WORLD_LABELS[world];
  const modeLabel = MODE_LABELS[mode];
  return worldLabel === modeLabel ? worldLabel : `${worldLabel} · ${modeLabel}`;
}

export function formatCrystals(value: number): string {
  const rounded = Math.round(value);
  return rounded === 1 ? "1 crystal" : `${INT_FORMAT.format(rounded)} crystals`;
}

export function formatCredits(value: number): string {
  const rounded = Math.round(value);
  return rounded === 1 ? "1 Credit" : `${INT_FORMAT.format(rounded)} Credits`;
}

export function formatTrackLevel(level: number): string {
  const rounded = Math.round(level);
  if (rounded <= 0) {
    return "Unstarted";
  }
  const roman = TRACK_ROMAN_NUMERALS[rounded];
  return roman === undefined
    ? `Level ${INT_FORMAT.format(rounded)}`
    : `Level ${roman}`;
}

export function formatArenaLabel(id: string): string {
  return ARENA_LABELS[id] ?? formatTitleIdentifier(id);
}

export function formatCombatKind(kind: CombatKind): string {
  switch (kind) {
    case "pvp":
      return "PvP Kill";
    case "pve_kill":
      return "Mob Slain";
    case "pve_death":
      return "Killed by Mob";
    case "env_death":
      return "Environment";
  }
}

export function formatBounceCategory(category: BounceCategory): string {
  switch (category) {
    case "banned":
      return "Banned";
    case "allowlist":
      return "Allowlist";
    case "maintenance":
      return "Maintenance";
    case "full":
      return "Server Full";
    case "kicked":
      return "Kicked";
    case "config_drop":
      return "Config Drop";
    case "other":
      return "Other";
  }
}

export function formatEndReason(reason: EndReason): string {
  switch (reason) {
    case "disconnect":
      return "Disconnect";
    case "kick":
      return "Kicked";
    case "timeout":
      return "Timed Out";
    case "erroneous_state":
      return "Protocol Error";
    case "shutdown":
      return "Server Shutdown";
    case "interrupted":
      return "Interrupted";
  }
}

export function activityGroupLabel(group: ActivityGroup): string {
  switch (group) {
    case "regular":
      return "Regular";
    case "active":
      return "Active";
    case "irregular":
      return "Irregular";
    case "inactive":
      return "Inactive";
  }
}

/**
 * Plain-language thresholds for the server's computeActivityIndex groups
 * (src/server/time.ts). The weekly hours are the steady weekly active playtime
 * that lands exactly on each threshold.
 */
export function activityGroupDescription(group: ActivityGroup): string {
  switch (group) {
    case "regular":
      return "Activity Index 3.5 or higher: about 15 or more active hours a week";
    case "active":
      return "Activity Index 1.75 to 3.49: about 3½ to 15 active hours a week";
    case "irregular":
      return "Activity Index 0.5 to 1.74: about 45 minutes to 3½ active hours a week";
    case "inactive":
      return "Activity Index below 0.5: little or no play in the last three weeks";
  }
}

export function activityGroupPillClass(group: ActivityGroup): string {
  switch (group) {
    case "regular":
      return "pill pill-group pill-regular";
    case "active":
      return "pill pill-group pill-active";
    case "irregular":
      return "pill pill-group pill-irregular";
    case "inactive":
      return "pill pill-group pill-inactive";
  }
}

export function formatTitleIdentifier(raw: string): string {
  const normalized = /^[A-Z0-9_-]+$/u.test(raw) ? raw.toLowerCase() : raw;
  return normalized
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replaceAll(/\b[a-z]/gu, (ch) => ch.toUpperCase());
}

const AVATAR_PALETTES: readonly (readonly [string, string, string])[] = [
  ["#0d5c50", "#2dd4bf", "#d9fbee"],
  ["#1d4ed8", "#60a5fa", "#dbeafe"],
  ["#6d28d9", "#a78bfa", "#ede9fe"],
  ["#9a3412", "#fb923c", "#ffedd5"],
  ["#0f766e", "#34d399", "#d1fae5"],
  ["#854d0e", "#facc15", "#fef9c3"],
  ["#9f1239", "#fb7185", "#ffe4e6"],
  ["#1e3a8a", "#38bdf8", "#e0f2fe"],
];

export type AvatarDescriptor = {
  readonly bg: string;
  readonly primary: string;
  readonly highlight: string;
  readonly activePixels: readonly (readonly [number, number])[];
};

function hashSeed(seed: string): number {
  let hash = 2_166_136_261;
  for (const ch of seed) {
    const code = ch.codePointAt(0) ?? 0;
    hash ^= code;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function buildAvatarDescriptor(seed: string): AvatarDescriptor {
  const hash = hashSeed(seed.toLowerCase());
  const palette = AVATAR_PALETTES[hash % AVATAR_PALETTES.length] ?? [
    "#0d5c50",
    "#2dd4bf",
    "#d9fbee",
  ];
  const pixels: [number, number][] = [];
  let bitCursor = hash ^ 2_779_096_410;

  for (let y = 1; y < 7; y += 1) {
    for (let x = 1; x < 4; x += 1) {
      const bit = bitCursor & 1;
      bitCursor = (bitCursor >>> 1) | ((bitCursor & 1) << 30);
      const isEyeSlot = y === 3 && x === 2;
      if (bit === 1 && !isEyeSlot) {
        pixels.push([x, y], [7 - x, y]);
      }
    }
  }

  return {
    bg: palette[0],
    primary: palette[1],
    highlight: palette[2],
    activePixels: pixels,
  };
}

export function formatDistanceKm(cm: number): string {
  const km = Math.max(0, cm) / 100_000;
  return km < 1
    ? `${INT_FORMAT.format(Math.round(Math.max(0, cm) / 100))} m`
    : `${ONE_DEC_FORMAT.format(km)} km`;
}

const MOON_PHASE_LABELS: readonly string[] = [
  "Full Moon",
  "Waning Gibbous",
  "Last Quarter",
  "Waning Crescent",
  "New Moon",
  "Waxing Crescent",
  "First Quarter",
  "Waxing Gibbous",
];

export function formatMoonPhase(phase: number): string {
  const normalized = ((Math.trunc(phase) % 8) + 8) % 8;
  return MOON_PHASE_LABELS[normalized] ?? "Full Moon";
}

export function formatMinecraftTime(dayTime: number): string {
  const ticks = ((Math.trunc(dayTime) % 24_000) + 24_000) % 24_000;
  const totalMinutes = Math.floor(((ticks + 6000) % 24_000) * (1440 / 24_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const period = hours >= 12 ? "PM" : "AM";
  const displayHour = hours % 12 === 0 ? 12 : hours % 12;
  return `${String(displayHour)}:${String(minutes).padStart(2, "0")} ${period}`;
}

export function buildLiveMapUrl(
  world: string,
  x: number,
  z: number,
  y = 64,
): string {
  return `https://bluemap.ts-mc.net/#${encodeURIComponent(world)}:${String(Math.round(x))}:${String(Math.round(y))}:${String(Math.round(z))}:250:0:0:0:0:perspective`;
}

const ADVANCEMENT_TAB_LABELS: Readonly<Record<string, string>> = {
  a_survival: "Survival",
  b_tracks: "Tracks",
  c_skills: "Skills",
  d_spells: "Spells",
  e_arena: "Mob Arena",
  f_search: "Search & Destroy",
  vanilla: "Vanilla",
};

export function formatAdvancementTab(tab: string): string {
  return ADVANCEMENT_TAB_LABELS[tab] ?? formatTitleIdentifier(tab);
}

export function formatShardOutcome(outcome: string): string {
  switch (outcome) {
    case "upgraded":
      return "Forged";
    case "failed":
      return "Failed";
    case "shattered":
      return "Shattered";
    default:
      return formatTitleIdentifier(outcome);
  }
}

export function formatStarRating(avg: number, count: number): string {
  return count <= 0
    ? "Unrated"
    : `${ONE_DEC_FORMAT.format(avg)} ★ (${INT_FORMAT.format(count)})`;
}
