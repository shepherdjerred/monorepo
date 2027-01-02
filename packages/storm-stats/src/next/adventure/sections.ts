import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";

/** Sections of the Adventure page. Old addresses redirect to some of them. */
export const adventureSections = [
  {
    id: "unlocks",
    label: "Unlocks",
    picture: itemPictureFile("experience_bottle"),
  },
  { id: "shards", label: "Storm Shards", picture: iconFile("crystal") },
  { id: "spells", label: "Spells", picture: itemPictureFile("enchanted_book") },
  { id: "quests", label: "Quests", picture: itemPictureFile("writable_book") },
  {
    id: "mobs",
    label: "Mobs and bosses",
    picture: itemPictureFile("zombie_spawn_egg"),
  },
] as const satisfies readonly PageSection[];
