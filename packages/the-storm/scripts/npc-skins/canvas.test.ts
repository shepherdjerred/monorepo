import { describe, expect, it } from "vitest";
import { SIZE } from "#bots/png.ts";
import { Skin, type Rgb } from "./canvas.ts";

const RED: Rgb = [200, 10, 10];
const BLUE: Rgb = [10, 10, 200];
const at = (skin: Skin, x: number, y: number) =>
  skin.pixels.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4);
const painted = (skin: Skin) =>
  skin.pixels.filter((value, index) => index % 4 === 3 && value > 0).length;
const arm = (model: "wide" | "slim") =>
  painted(new Skin(model).all("armR", "base", RED));

describe("Skin", () => {
  it("places faces where Minecraft reads them", () => {
    const skin = new Skin("wide")
      .px(["head", "base", "front"], [0, 0], RED)
      .px(["armL", "over", "back"], [3, 11], BLUE);
    expect(at(skin, 8, 8)).toEqual(Uint8Array.from([...RED, 255]));
    expect(at(skin, 63, 63)).toEqual(Uint8Array.from([...BLUE, 255]));
    expect(painted(skin)).toBe(2);
  });

  it("draws arms three pixels wide on a slim skin", () => {
    expect(arm("wide")).toBe(4 * 4 * 12 + 2 * 16);
    expect(arm("slim")).toBe(2 * (4 + 3) * 12 + 2 * 12);
  });

  it("clips paint to the face", () => {
    const skin = new Skin("wide");
    skin.rect(["body", "base", "front"], [6, 10, 9, 9], RED);
    expect(painted(skin)).toBe(4);
  });

  it("cuts an opening in the outer layer only", () => {
    const skin = new Skin("wide")
      .all("head", "base", RED)
      .all("head", "over", BLUE)
      .clear("head", "front", [0, 0, 8, 8]);
    expect(at(skin, 8, 8)).toEqual(Uint8Array.from([...RED, 255]));
    expect(at(skin, 40, 8)).toEqual(Uint8Array.from([0, 0, 0, 0]));
  });

  it("rejects pixel art that names an unknown colour", () => {
    const skin = new Skin("wide");
    expect(() =>
      skin.art(["head", "base", "front"], [0, 0], [".a"], {}),
    ).toThrow("pixel art uses a without a colour");
  });
});
