import type { ReactNode } from "react";
import { iconFile, iconNames } from "@shepherdjerred/storm-theme/art";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";

// Names that come from the server may have no drawing; the row then has none.

/** A skill's or track's drawing, if there is one. */
export function iconArt(name: string): string | undefined {
  return iconNames.some((icon) => icon === name) ? iconFile(name) : undefined;
}

/** What stands for a mob the theme has no spawn egg for. */
const MOB_STAND_INS: Readonly<Record<string, string>> = {
  bee: "honeycomb",
  bogged: "arrow",
  dolphin: "cod",
  endermite: "ender_pearl",
  goat: "wheat",
  guardian: "prismarine_shard",
  hoglin: "leather",
  iron_golem: "iron_block",
  llama: "lead",
  phantom: "phantom_membrane",
  polar_bear: "salmon",
  snow_golem: "snowball",
  trader_llama: "lead",
};

/** A mob is shown by its spawn egg, or by something of its own, or a bone. */
export function mobArt(mob: string): string | undefined {
  return itemArt(`${mob}_spawn_egg`) ?? itemArt(MOB_STAND_INS[mob] ?? "bone");
}

/**
 * A bare picture, for the theme parts that draw their own frame. Without one,
 * the same space is kept so labels stay in line.
 */
export function art(file: string | undefined, size = 20): ReactNode {
  return file === undefined ? (
    <span style={{ display: "inline-block", width: size, height: size }} />
  ) : (
    <Picture file={file} size={size} />
  );
}
