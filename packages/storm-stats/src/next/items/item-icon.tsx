import { itemSheet, itemSheetPosition } from "@shepherdjerred/storm-theme/art";

const ROWS = Math.ceil(itemSheet.items.length / itemSheet.columns);

/** An item's picture from the theme's sheet; its name belongs beside it. */
export function ItemIcon({
  id,
  size = 32,
}: {
  readonly id: string;
  /** In pixels. Whole multiples of 16 stay crisp. */
  readonly size?: number;
}) {
  const { x, y } = itemSheetPosition(id);
  const scale = size / itemSheet.cell;
  return (
    <span
      className="itemsIcon"
      aria-hidden="true"
      style={{
        inlineSize: size,
        blockSize: size,
        backgroundImage: `url(/storm/${itemSheet.file})`,
        backgroundPosition: `${String(-x * scale)}px ${String(-y * scale)}px`,
        backgroundSize: `${String(itemSheet.columns * size)}px ${String(ROWS * size)}px`,
      }}
    />
  );
}
