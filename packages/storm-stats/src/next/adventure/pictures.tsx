import type { ReactNode } from "react";
import { iconFile, iconNames } from "@shepherdjerred/storm-theme/art";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";

// Names that come from the server may have no drawing; the row then has none.

/** A skill's or track's drawing, if there is one. */
export function iconArt(name: string): string | undefined {
  return iconNames.some((icon) => icon === name) ? iconFile(name) : undefined;
}

/** A mob is shown by its spawn egg. */
export function mobArt(mob: string): string | undefined {
  return itemArt(`${mob}_spawn_egg`);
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
