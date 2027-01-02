import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { BoardId } from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import {
  formatDecimal,
  formatInt,
  formatPercent,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

type Cell = number | string | null;

type Column = {
  /** Its name in a row's `details`. */
  readonly key: string;
  readonly header: string;
  readonly format: (value: Cell) => string;
};

export type BoardInfo = {
  readonly label: string;
  /** The file of its picture (see `Picture`). */
  readonly picture: string;
  /** What the value counts, then what one of it is called. */
  readonly unit: readonly [many: string, one: string];
  readonly columns: readonly Column[];
  /** Counted by Minecraft itself, so it goes back before the stats do. */
  readonly allTime?: true;
  readonly decimals?: 1;
};

/** A count; under one it says so instead of showing zero. */
export function formatValue(value: number, decimals?: 1): string {
  if (decimals === 1) return formatDecimal(value, 1);
  return value > 0 && value < 0.5 ? "<1" : formatInt(value);
}

const count = (value: Cell) =>
  typeof value === "number" ? formatInt(value) : "–";

function column(
  key: string,
  header: string,
  format: Column["format"] = count,
): Column {
  return { key, header, format };
}

const hours = (value: Cell) =>
  typeof value === "number" ? `${formatValue(value)}h` : "–";
const decimal = (value: Cell) =>
  typeof value === "number" ? formatDecimal(value, 2) : "–";
const percent = (value: Cell) =>
  typeof value === "number" ? formatPercent(value, 0) : "–";
const words = (value: Cell) =>
  typeof value === "string" ? formatTitleIdentifier(value) : "–";
const text = (value: Cell) => (typeof value === "string" ? value : "–");

export const BOARDS: Readonly<Record<BoardId, BoardInfo>> = {
  playtime: {
    label: "Playtime",
    picture: itemPictureFile("clock"),
    unit: ["hours", "hour"],
    columns: [
      column("connected", "Connected", hours),
      column("sessions", "Sessions"),
      column("activity", "Activity", decimal),
    ],
  },
  survival: {
    label: "Longest survival",
    picture: itemPictureFile("totem_of_undying"),
    unit: ["hours alive", "hour alive"],
    columns: [],
    allTime: true,
    decimals: 1,
  },
  blocks: {
    label: "Blocks mined",
    picture: itemPictureFile("iron_pickaxe"),
    unit: ["blocks", "block"],
    columns: [],
    allTime: true,
  },
  ores: {
    label: "Ores mined",
    picture: itemPictureFile("iron_ore"),
    unit: ["ores", "ore"],
    columns: [],
    allTime: true,
  },
  elytra: {
    label: "Elytra distance",
    picture: itemPictureFile("phantom_membrane"),
    unit: ["km flown", "km flown"],
    columns: [],
    allTime: true,
  },
  fish: {
    label: "Fish caught",
    picture: itemPictureFile("cod"),
    unit: ["fish", "fish"],
    columns: [],
    allTime: true,
  },
  trades: {
    label: "Villager trades",
    picture: itemPictureFile("emerald"),
    unit: ["trades", "trade"],
    columns: [],
    allTime: true,
  },
  advancements: {
    label: "Advancements",
    picture: itemPictureFile("filled_map"),
    unit: ["unlocked", "unlocked"],
    columns: [column("storm", "Storm"), column("vanilla", "Vanilla")],
    allTime: true,
  },
  quests: {
    label: "Quests",
    picture: itemPictureFile("writable_book"),
    unit: ["quest points", "quest point"],
    columns: [
      column("completed", "Completed"),
      column("collections", "Collections"),
      column("daily", "Daily"),
      column("weekly", "Weekly"),
    ],
  },
  tracks: {
    label: "Tracks",
    picture: iconFile("spellcaster"),
    unit: ["track levels", "track level"],
    columns: [
      column("shopkeeper", "Shopkeeper"),
      column("mechanic", "Mechanic"),
      column("spellcaster", "Spellcaster"),
      column("governor", "Governor"),
    ],
  },
  spells: {
    label: "Spellcasting",
    picture: itemPictureFile("enchanted_book"),
    unit: ["spells cast", "spell cast"],
    columns: [column("known", "Spells known"), column("foci", "Foci")],
  },
  skills: {
    label: `Skills (${String(STORM_SKILLS.length)})`,
    picture: iconFile("mining"),
    unit: ["level", "level"],
    columns: [column("xp", "XP")],
  },
  kills: {
    label: "Player kills",
    picture: itemPictureFile("iron_sword"),
    unit: ["kills", "kill"],
    columns: [
      column("deaths", "Deaths"),
      column("kdr", "K/D", decimal),
      column("weapon", "Best weapon", words),
    ],
  },
  mobs: {
    label: "Toughest mob slain",
    picture: itemPictureFile("bone"),
    unit: ["mob level", "mob level"],
    columns: [column("slain", "Mobs slain")],
  },
  bosses: {
    label: "Bosses slain",
    picture: itemPictureFile("nether_star"),
    unit: ["bosses", "boss"],
    columns: [
      column("dragon", "Dragon"),
      column("wither", "Wither"),
      column("warden", "Warden"),
      column("elder", "Elder guardian"),
    ],
    allTime: true,
  },
  "search-and-destroy": {
    label: "Search and Destroy",
    picture: itemPictureFile("tnt"),
    unit: ["wins", "win"],
    columns: [
      column("matches", "Matches"),
      column("kda", "K/D/A", text),
      column("winRate", "Win rate", percent),
      column("streak", "Best streak"),
      column("accuracy", "Accuracy", percent),
    ],
  },
  colosseum: {
    label: "Colosseum",
    picture: itemPictureFile("shield"),
    unit: ["best wave", "best wave"],
    columns: [
      column("runs", "Runs"),
      column("clears", "Full clears"),
      column("vaults", "Vaults"),
    ],
  },
  "survival-arena": {
    label: "Survival arena",
    picture: iconFile("camp"),
    unit: ["XP", "XP"],
    columns: [column("runs", "Runs"), column("event", "Best event", text)],
  },
  crystals: {
    label: "Crystals",
    picture: iconFile("crystal"),
    unit: ["crystals", "crystal"],
    columns: [column("credits", "S&D credits")],
  },
};

export const BOARD_GROUPS: readonly {
  readonly label: string;
  readonly boards: readonly BoardId[];
}[] = [
  { label: "Playing", boards: ["playtime", "survival"] },
  {
    label: "Adventure",
    boards: ["blocks", "ores", "elytra", "fish", "trades"],
  },
  {
    label: "Progress",
    boards: ["advancements", "quests", "tracks", "spells", "skills"],
  },
  { label: "Fighting", boards: ["kills", "mobs", "bosses"] },
  {
    label: "Games",
    boards: ["search-and-destroy", "colosseum", "survival-arena"],
  },
  { label: "Trading", boards: ["crystals"] },
];
