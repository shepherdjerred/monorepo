import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import art from "#data/scripts/icon-art.json";
import {
  iconFile,
  iconNames,
  itemPictureFile,
  itemPictureNames,
  itemSheet,
  itemSheetPosition,
} from "#src/art.ts";

const assets = new URL("../assets/", import.meta.url);
const exists = (file: string) => Bun.file(new URL(file, assets)).exists();
async function pngNames(directory: string): Promise<string[]> {
  const glob = new Bun.Glob("*.png");
  const files = await Array.fromAsync(
    glob.scan(fileURLToPath(new URL(directory, assets))),
  );
  return files.map((file) => file.slice(0, -".png".length)).toSorted();
}

describe("pixel art manifest", () => {
  test("lists every icon drawing and file", async () => {
    const names = [...iconNames].toSorted();
    expect(Object.keys(art.icons).toSorted()).toEqual(names);
    expect(await pngNames("icons/")).toEqual(names);
    for (const name of iconNames) {
      expect(await exists(iconFile(name)), name).toBe(true);
    }
  });

  test("lists every item picture", async () => {
    expect(await pngNames("items/")).toEqual(
      [...itemPictureNames, "sheet"].toSorted(),
    );
    for (const name of itemPictureNames) {
      expect(await exists(itemPictureFile(name)), name).toBe(true);
    }
  });

  test("places every indexed item inside the sheet", async () => {
    const header = new DataView(
      await Bun.file(new URL(itemSheet.file, assets)).arrayBuffer(),
    );
    const [width, height] = [header.getUint32(16), header.getUint32(20)];
    expect(width).toBe(itemSheet.columns * itemSheet.cell);
    expect(new Set(itemSheet.items.map(({ id }) => id)).size).toBe(
      itemSheet.items.length,
    );
    for (const { id } of itemSheet.items) {
      const { x, y } = itemSheetPosition(id);
      expect(x + itemSheet.cell).toBeLessThanOrEqual(width);
      expect(y + itemSheet.cell).toBeLessThanOrEqual(height);
    }
  });

  test("rejects unknown names", () => {
    expect(() => iconFile("nope")).toThrow('Unknown Storm icon "nope"');
    expect(() => itemPictureFile("sheet")).toThrow("Unknown item picture");
    expect(() => itemSheetPosition("nope")).toThrow('Unknown item "nope"');
  });
});
