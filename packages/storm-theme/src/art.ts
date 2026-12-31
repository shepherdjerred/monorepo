import pictures from "#data/assets/items/pictures.json";
import sheet from "#data/assets/items/sheet.json";

// Lookup for the pixel art in assets/. Paths are relative to the assets folder,
// which sites serve as /storm/. Ownership of each set is in assets/README.md.

/** The Storm's own drawings. */
export const iconNames = [
  "mining",
  "woodcutting",
  "excavation",
  "herbalism",
  "fishing",
  "swords",
  "axes",
  "archery",
  "unarmed",
  "taming",
  "repair",
  "alchemy",
  "smelting",
  "salvage",
  "cooking",
  "acrobatics",
  "arcana",
  "exploration",
  "seafaring",
  "trading",
  "shopkeeper",
  "mechanic",
  "spellcaster",
  "governor",
  "town",
  "camp",
  "crystal",
  "land",
  "stargate",
] as const;
export type IconName = (typeof iconNames)[number];

/** Minecraft item pictures; a `-rrggbb` suffix is a potion color. */
export const itemPictureNames: readonly string[] = [...pictures];

export function iconFile(name: string): string {
  if (!iconNames.some((icon) => icon === name)) {
    throw new Error(`Unknown Storm icon "${name}"`);
  }
  return `icons/${name}.png`;
}

export function itemPictureFile(name: string): string {
  if (!itemPictureNames.includes(name)) {
    throw new Error(`Unknown item picture "${name}"`);
  }
  return `items/${name}.png`;
}

// Every Minecraft item on one image. Its index is large, so keep this lookup
// free of module-level work: bundlers then drop it from pages that do not use it.

export const itemSheet = {
  file: "items/sheet.png",
  cell: sheet.cell,
  columns: sheet.columns,
  items: sheet.items,
} as const;

/** Top-left pixel of an item's picture in the sheet. */
export function itemSheetPosition(id: string): { x: number; y: number } {
  const index = sheet.items.findIndex((item) => item.id === id);
  if (index === -1) throw new Error(`Unknown item "${id}"`);
  return {
    x: (index % sheet.columns) * sheet.cell,
    y: Math.floor(index / sheet.columns) * sheet.cell,
  };
}
