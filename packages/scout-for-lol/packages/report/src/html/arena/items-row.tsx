import { palette } from "@scout-for-lol/design-system/satori/colors";
import { getItemImage } from "#src/game-images/image-cache.ts";

const ITEM_SIZE = 26;

function isPrismaticItem(itemId: number): boolean {
  return itemId.toString().startsWith("44");
}

function ItemSlot({ itemId }: { itemId: number }) {
  if (itemId === 0) {
    return (
      <div
        style={{
          boxSizing: "border-box",
          width: ITEM_SIZE,
          height: ITEM_SIZE,
          display: "flex",
          backgroundColor: palette.blue[5],
          border: `1px solid ${palette.gold[6]}`,
        }}
      />
    );
  }

  const prismatic = isPrismaticItem(itemId);
  return (
    <div
      style={{
        width: ITEM_SIZE,
        height: ITEM_SIZE,
        display: "flex",
        position: "relative",
      }}
    >
      <img
        src={getItemImage(itemId)}
        alt=""
        width={ITEM_SIZE}
        height={ITEM_SIZE}
        style={{
          boxSizing: "border-box",
          width: ITEM_SIZE,
          height: ITEM_SIZE,
          border: prismatic
            ? `1px solid transparent`
            : `1px solid ${palette.gold[5]}`,
        }}
      />
      {prismatic && (
        <div
          style={{
            boxSizing: "border-box",
            position: "absolute",
            top: -2,
            left: -2,
            right: -2,
            bottom: -2,
            display: "block",
            border: `2px solid #8338ec`,
            boxShadow: `0 0 6px rgba(131, 56, 236, 0.7)`,
          }}
        />
      )}
    </div>
  );
}

export function ItemsRow({ items }: { items: number[] }) {
  const slottedItems = [
    { slot: "slot-1", itemId: items[0] ?? 0 },
    { slot: "slot-2", itemId: items[1] ?? 0 },
    { slot: "slot-3", itemId: items[2] ?? 0 },
    { slot: "slot-4", itemId: items[3] ?? 0 },
    { slot: "slot-5", itemId: items[4] ?? 0 },
    { slot: "slot-6", itemId: items[5] ?? 0 },
  ];
  return (
    <div style={{ display: "flex", justifyContent: "center", gap: 3 }}>
      {slottedItems.map(({ slot, itemId }) => (
        <ItemSlot key={slot} itemId={itemId} />
      ))}
    </div>
  );
}
