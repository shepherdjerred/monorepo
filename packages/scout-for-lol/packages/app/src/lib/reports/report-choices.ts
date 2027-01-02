/**
 * What the simple report form offers: a few ready-made reports and a few
 * times to post them. Anything else is made in Explore.
 */
import {
  SCOUTQL_PRESETS,
  type ScoutQlPreset,
} from "@scout-for-lol/data/model/scoutql/editor/presets.ts";
import { myWeekPreset } from "@scout-for-lol/data/model/scoutql/presets/my-week.ts";

/** The listed presets offered to a whole server, in the order shown. */
export const SERVER_PRESET_IDS: readonly string[] = [
  "who-climbed",
  "best-duos",
  "highlights",
];

function listedPreset(id: string): ScoutQlPreset {
  const preset = SCOUTQL_PRESETS.find((candidate) => candidate.id === id);
  if (preset === undefined) throw new Error(`No report preset "${id}"`);
  return preset;
}

export const SERVER_PRESETS: readonly ScoutQlPreset[] = SERVER_PRESET_IDS.map(
  (id) => listedPreset(id),
);

/**
 * "My week" is about one person, so it is offered only when the reader has a
 * linked account in this server.
 */
export function reportChoices(riotId: string | null): readonly ScoutQlPreset[] {
  return riotId === null
    ? SERVER_PRESETS
    : [myWeekPreset(riotId), ...SERVER_PRESETS];
}

type LinkedAccount = {
  riotGameName: string | null;
  riotTagLine: string | null;
};

/** A full Riot ID of any one of the reader's accounts, which covers them all. */
export function readerRiotId(
  player: { accounts: readonly LinkedAccount[] } | null,
): string | null {
  for (const account of player?.accounts ?? []) {
    if (account.riotGameName !== null && account.riotTagLine !== null) {
      return `${account.riotGameName}#${account.riotTagLine}`;
    }
  }
  return null;
}

const WHEN = [
  { value: "0 9 * * *", label: "Every day at 9 AM" },
  { value: "0 9 * * 0", label: "Sundays at 9 AM" },
  { value: "0 9 * * 1", label: "Mondays at 9 AM" },
  { value: "0 9 1 * *", label: "1st of the month at 9 AM" },
];

export const DEFAULT_WHEN = "0 9 * * 0";

/** Names for times once offered, which saved reports still post at. */
const SAVED_ONLY: Readonly<Record<string, string>> = {
  "0 0 * * *": "Every day at midnight",
  "0 12 * * *": "Every day at noon",
  "0 0 * * 0": "Sundays at midnight",
  "0 0 * * 1": "Mondays at midnight",
  "0 0 1 * *": "1st of the month at midnight",
};

/** The times offered. A saved report keeps a schedule that is none of them. */
export function whenOptions(
  saved?: string,
): { value: string; label: string }[] {
  if (saved === undefined || WHEN.some((option) => option.value === saved)) {
    return WHEN;
  }
  const label = SAVED_ONLY[saved] ?? `Custom (${saved})`;
  return [{ value: saved, label }, ...WHEN];
}
