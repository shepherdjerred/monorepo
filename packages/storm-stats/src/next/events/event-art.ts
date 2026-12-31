import { themeCatalog } from "@shepherdjerred/storm-theme";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import type { CSSProperties } from "react";
import type { ActivityKind } from "@shepherdjerred/storm-stats/shared/next/events.ts";

/** Which picture stands for each event and activity. */

const EVENT_PICTURES: Readonly<Record<string, string>> = {
  "winter-vigil": "snowball",
  "deep-freeze": "fishing_rod",
  heartstorm: "poppy",
  "green-gale": "oak_sapling",
  "thaw-festival": "wheat_seeds",
  bloomstorm: "honey_bottle",
  solstice: "sunflower",
  skyfire: "firework_rocket",
  "deepwater-derby": "nautilus_shell",
  "harvest-moon": "wheat",
  stormnight: "cookie",
  hearthfeast: "pumpkin_pie",
};

export const ACTIVITY_LOOKS: Readonly<
  Record<ActivityKind, { readonly label: string; readonly picture: string }>
> = {
  doors: { label: "Doors", picture: itemPictureFile("oak_door") },
  hunt: { label: "Hunt", picture: itemPictureFile("spyglass") },
  goal: { label: "Goal for everyone", picture: itemPictureFile("target") },
  contest: { label: "Contest", picture: itemPictureFile("gold_ingot") },
  quests: { label: "Quest", picture: itemPictureFile("writable_book") },
  shop: { label: "Shop", picture: iconFile("shopkeeper") },
  npc: { label: "Meet", picture: itemPictureFile("name_tag") },
  drops: { label: "Mob drops", picture: itemPictureFile("rotten_flesh") },
  xpBoost: {
    label: "Bonus skill XP",
    picture: itemPictureFile("experience_bottle"),
  },
};

export function eventPicture(slug: string): string {
  const name = EVENT_PICTURES[slug];
  if (name === undefined) throw new Error(`No picture for event ${slug}`);
  return itemPictureFile(name);
}

function theme(id: string) {
  const found = themeCatalog.themes.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`Unknown Storm theme ${id}`);
  return found;
}

/** The season's picture of Spawn, as the site serves it. */
export function eventScenery(themeId: string, size: "desktop" | "mobile") {
  const scenery = themeCatalog.scenery[theme(themeId).scenery];
  if (scenery === undefined) throw new Error(`No scenery for ${themeId}`);
  return `/storm/${scenery[size]}`;
}

/** Sets `--event-accent` to the event's own theme colour. */
export function eventAccent(themeId: string): CSSProperties {
  const { light, dark } = theme(themeId).palettes;
  const style: CSSProperties & { "--event-accent": string } = {
    "--event-accent": `light-dark(${light.accent}, ${dark.accent})`,
  };
  return style;
}

export function eventPath(event: {
  readonly slug: string;
  readonly occurrence: { readonly year: number };
}): string {
  return `/events/${event.slug}/${String(event.occurrence.year)}`;
}
