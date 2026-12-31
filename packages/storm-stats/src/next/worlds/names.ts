/** How the Worlds pages name worlds, ways of travel and amounts. */
import { itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { WORLD_LABELS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import type {
  Days,
  WorldId,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { formatFullDay } from "@shepherdjerred/storm-stats/next/ui/charts/time-series.ts";

export const WORLD_PICTURES: Readonly<Record<WorldId, string>> = {
  frontier: itemPictureFile("compass"),
  world: itemPictureFile("bell"),
  map2: itemPictureFile("grass_block"),
  skylands: itemPictureFile("feather"),
  world_nether: itemPictureFile("blackstone"),
  world_the_end: itemPictureFile("end_stone"),
  creative: itemPictureFile("crafting_table"),
};

export const worldHref = (id: WorldId) => `/worlds/${id}`;
export const worldName = (id: WorldId) => WORLD_LABELS[id];

const WAYS: ReadonlyMap<string, string> = new Map([
  ["spawn", "/spawn"],
  ["home", "/home"],
  ["tpa", "/tpa"],
  ["back", "/back"],
  ["warp", "/warp"],
  ["rtp", "Random teleport"],
  ["command", "Another command"],
  ["plugin", "Moved by the server"],
  ["exit_bed", "Leaving a bed"],
  ["consumable_effect", "Chorus fruit"],
  ["spectate", "Spectating"],
  ["dismount", "Getting off a mount"],
]);

export const wayName = (way: string) => WAYS.get(way) ?? inWords(way);

const ACTIONS: ReadonlyMap<string, string> = new Map([
  ["build", "Placing blocks"],
  ["break", "Breaking blocks"],
  ["interact", "Using doors, buttons and the like"],
  ["open_container", "Opening chests"],
  ["use_redstone", "Using redstone"],
  ["damage_entity", "Hurting animals and things"],
  ["interact_entity", "Using animals and things"],
  ["place_entity", "Placing boats, frames and stands"],
  ["attack_player", "Attacking players"],
  ["teleport_into", "Teleporting in"],
  ["set_home", "Setting a home"],
  ["lock", "Locking"],
  ["pickup", "Picking up items"],
  ["item_transfer", "Moving items"],
]);

export const actionName = (action: string) =>
  ACTIONS.get(action) ?? inWords(action);

/** A mob, a biome or a cause of damage, which the game writes as `ENUM_NAMES`. */
export const thingName = (id: string) => inWords(id.toLowerCase());

const HOUR_MS = 3_600_000;
const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const TENTHS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export function hours(ms: number): string {
  const value = ms / HOUR_MS;
  return `${(value < 10 ? TENTHS : WHOLE).format(value)}h`;
}

export const count = (value: number) => WHOLE.format(value);

/** "Nov 25, 2026 to Dec 8, 2026", or nothing before a whole day. */
export function daysNote(days: Days): string | undefined {
  if (days === null) return undefined;
  if (days.from === days.to) return formatFullDay(days.from);
  return `${formatFullDay(days.from)} to ${formatFullDay(days.to)}`;
}
