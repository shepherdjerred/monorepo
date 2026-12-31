import { itemSheet, itemSheetPosition } from "@shepherdjerred/storm-theme/art";
import "./item-icon.css";

const ROWS = Math.ceil(itemSheet.items.length / itemSheet.columns);
const PICTURED: ReadonlySet<string> = new Set(
  itemSheet.items.map(({ id }) => id),
);

/**
 * An item's picture from the theme's sheet, or an empty square when the sheet
 * has none. Its name belongs beside it.
 */
export function ItemIcon({
  id,
  size = 32,
}: {
  readonly id: string;
  /** In pixels. Whole multiples of 16 stay crisp. */
  readonly size?: number;
}) {
  if (!PICTURED.has(id))
    return (
      <span
        className="itemsIcon itemsNoPicture"
        aria-hidden="true"
        style={{ inlineSize: size, blockSize: size }}
      />
    );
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
