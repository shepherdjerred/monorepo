import type { ReactNode } from "react";
import {
  iconFile,
  iconNames,
  itemPictureFile,
  itemPictureNames,
} from "@shepherdjerred/storm-theme/art";

// Names that come from the server may have no drawing; the row then has none.

/** An item's picture, if the theme draws it. */
export function itemArt(name: string): string | undefined {
  return itemPictureNames.includes(name) ? itemPictureFile(name) : undefined;
}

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
    <img
      src={`/storm/${file}`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
    />
  );
}
