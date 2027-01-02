import {
  itemPictureFile,
  itemPictureNames,
} from "@shepherdjerred/storm-theme/art";

/** An item's picture by the name the server sends, if the theme draws it. */
export function itemArt(name: string): string | undefined {
  return itemPictureNames.includes(name) ? itemPictureFile(name) : undefined;
}
