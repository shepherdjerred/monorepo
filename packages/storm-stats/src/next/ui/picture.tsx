import type { ReactNode } from "react";

/**
 * Pixel art from storm-theme's assets, which the site serves as /storm/. It is
 * decorative: put the thing's name beside it.
 *
 * `file` is a path from `@shepherdjerred/storm-theme/art`, such as
 * `iconFile("mining")`. `slot` draws an inventory slot around an item.
 */
export function Picture({
  file,
  size = 16,
  slot = false,
}: {
  readonly file: string;
  /** In pixels. Whole multiples of 16 stay crisp. */
  readonly size?: number;
  readonly slot?: boolean;
}): ReactNode {
  return (
    <span className={slot ? "stormSlot" : "stormIcon"} aria-hidden="true">
      <img
        src={`/storm/${file}`}
        alt=""
        width={size}
        height={size}
        loading="lazy"
      />
    </span>
  );
}
