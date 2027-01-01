/** Farm, forest, mine, rail and river hands. */
import {
  cloth,
  hex,
  knit,
  leather,
  patched,
  plaid,
  shade,
  soaked,
  strands,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, look } from "./shared.ts";

export const WORKERS = [
  look(
    "martha",
    "Straw hat, wheat kerchief, patched field dress",
    {
      model: "slim",
      tone: "pale",
      eyes: "blue",
      hair: "blond",
      style: "bun",
      freckles: true,
      age: "old",
    },
    (s) => {
      W.trousers(s, cloth(hex("6a5a40")));
      W.shirt(s, cloth(C.sage), 6, 1);
      W.skirt(
        s,
        soaked(patched(cloth(C.sage), cloth(hex("a58a55")), 0.15), 8, 0.25),
        9,
      );
      W.cuffs(s, cloth(hex("a9b688")), 5);
      W.apron(s, cloth(C.linen), hex("a08c62"), { bib: true, length: 6 });
      W.scarf(s, cloth(C.wheat), 0);
      W.boots(s, C.spruce, 3);
      H.hat(s, strands(C.straw), hex("7b5430"), hex("b8923f"));
    },
  ),
  look(
    "hale",
    "Sleeveless linen, braces, straw hat, chaff on the trousers",
    {
      model: "wide",
      tone: "brown",
      eyes: "brown",
      hair: "black",
      style: "short",
    },
    (s) => {
      W.trousers(s, patched(cloth(hex("6b573c")), cloth(hex("8f7548")), 0.15));
      W.shirt(s, cloth(C.linen), 2, 2);
      s.art(
        ["body", "over", "front"],
        [1, 0],
        Array.from({ length: 10 }, () => "b....b"),
        { b: C.spruce },
      );
      s.art(
        ["body", "over", "back"],
        [1, 0],
        [
          "b....b",
          "b....b",
          ".b..b.",
          ".b..b.",
          "..bb..",
          "..bb..",
          "..bb..",
          "..bb..",
        ],
        { b: C.spruce },
      );
      W.scarf(s, cloth(C.brick), 0);
      W.boots(s, C.hide, 4);
      H.hat(s, strands(C.straw), C.brick, hex("b8923f"));
    },
  ),
  look(
    "rowan",
    "Forest-green plaid, hide vest, full chestnut beard",
    {
      model: "wide",
      tone: "fair",
      eyes: "green",
      hair: "chestnut",
      style: "short",
      beard: "full",
      bushy: true,
    },
    (s) => {
      W.trousers(s, cloth(hex("51452f")));
      W.shirt(s, plaid(hex("4f6b3e"), hex("3b522f"), C.bark), 10, 0);
      W.vest(s, leather(C.hide), 4);
      W.belt(s, C.bark, C.steel, 9);
      W.gloves(s, C.tan, 3);
      W.boots(s, C.spruce, 6, C.tan);
    },
  ),
  look(
    "bryn",
    "Brick-red plaid, rolled sleeves, knit cap, long fair plait",
    {
      model: "slim",
      tone: "pale",
      eyes: "grey",
      hair: "sandy",
      style: "braid",
    },
    (s) => {
      W.trousers(s, leather(hex("5b452e")));
      W.shirt(s, plaid(hex("94402f"), hex("74301f"), C.bark), 6, 1);
      W.cuffs(s, cloth(C.linen), 5);
      s.art(
        ["body", "over", "front"],
        [1, 0],
        Array.from({ length: 9 }, () => "b....b"),
        { b: C.bark },
      );
      W.belt(s, C.bark, C.brass, 9);
      H.braid(s, hex("a5804a"), C.brick);
      W.boots(s, C.bark, 5);
      H.hat(s, knit(hex("6d6a60")), hex("6d6a60"), hex("545149"));
    },
  ),
  look(
    "cole",
    "Coal-dusted linen, neckerchief, hauler's shoulder pad",
    {
      model: "wide",
      tone: "warm",
      eyes: "blue",
      hair: "brown",
      style: "short",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("4b443c")), 6, 0.25));
      W.shirt(
        s,
        patched(cloth(hex("9c9078")), cloth(hex("5e574b")), 0.28),
        6,
        1,
      );
      W.cuffs(s, cloth(hex("847a66")), 5);
      W.scarf(s, cloth(hex("7c5a2e")), 1);
      W.strap(s, C.hide, "right");
      s.ring(["armR", "over"], [0, 3], leather(C.hide));
      s.rect(["armR", "over", "top"], [0, 0, 4, 4], leather(C.hide));
      W.belt(s, C.bark, C.steel, 9);
      W.boots(s, C.soot, 5);
      s.art(["head", "base", "front"], [1, 5], ["c....c", "c....."], {
        c: hex("7a604c"),
      });
    },
  ),
  look(
    "dorran",
    "Foreman's brass-rimmed iron cap with a lamp, grey beard",
    {
      model: "wide",
      tone: "olive",
      eyes: "brown",
      hair: "grey",
      style: "crop",
      beard: "full",
      age: "old",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("433e39")), 7, 0.2));
      W.shirt(s, cloth(hex("6f5a42")), 9, 0);
      W.vest(s, leather(hex("4b3826")), 4);
      W.belt(s, C.bark, C.brass, 9);
      W.gloves(s, C.hide, 3);
      W.boots(s, C.soot, 6, hex("5b5c5e"));
      H.helmet(s, C.cobble, { rim: C.brass });
      s.art(["head", "over", "front"], [3, 0], ["ll", "ll"], {
        l: hex("ffd978"),
      });
    },
  ),
  look(
    "marcus",
    "Rail foreman's canvas vest with cream bands, rolled plans",
    {
      model: "wide",
      tone: "dark",
      eyes: "brown",
      hair: "black",
      style: "crop",
      beard: "moustache",
    },
    (s) => {
      W.trousers(s, cloth(hex("4f4638")));
      W.shirt(s, cloth(hex("a3967a")), 6, 1);
      W.cuffs(s, cloth(C.linen), 5);
      W.vest(s, cloth(hex("9a5a2a")), 2);
      s.ring(["body", "over"], [5, 6], C.cream);
      s.ring(["body", "over"], [8, 9], C.cream);
      s.clear("body", "front", [3, 0, 2, 11]);
      W.belt(s, C.bark, C.steel, 10);
      s.art(["legL", "over", "left"], [1, 0], ["ww", "ww", "ww", "ww"], {
        w: C.cream,
      });
      W.gloves(s, C.tan, 2);
      W.boots(s, C.bark, 5);
      H.hat(s, cloth(hex("5a5348")), C.brass, C.bark);
    },
  ),
  look(
    "finn",
    "Cream cable-knit, bait pouch, river-stained trousers",
    {
      model: "wide",
      tone: "fair",
      eyes: "blue",
      hair: "sandy",
      style: "curls",
      beard: "short",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("59605a")), 5, 0.3));
      W.shirt(
        s,
        (at) =>
          at.part === "body" && (at.x === 2 || at.x === 5)
            ? shade(C.cream, at.y % 3 === 0 ? -0.25 : 0.1)
            : knit(C.cream)(at),
        11,
        0,
      );
      W.belt(s, C.rope, C.steel, 10);
      W.pouch(s, C.tan, "left");
      W.boots(s, hex("3a3a34"), 7, hex("55554c"));
    },
  ),
  look(
    "nora",
    "Waxed olive jacket, coil of rope across the chest",
    {
      model: "slim",
      tone: "deep",
      eyes: "hazel",
      hair: "black",
      style: "braid",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("4c4a40")), 5, 0.25));
      W.shirt(s, knit(hex("a79a7e")), 10, 0);
      W.coat(s, leather(hex("5d6244")), { gap: 2, skirt: 3, sleeve: 9 });
      W.strap(s, C.rope, "left");
      s.art(["body", "over", "front"], [4, 8], ["rrrr", "r..r", "rrrr"], {
        r: C.rope,
      });
      W.cuffs(s, hex("474b33"), 8);
      H.kerchief(s, cloth(hex("8f4a34")), hex("6e3626"));
      W.boots(s, hex("3a3a34"), 6);
    },
  ),
  look(
    "winston",
    "Brass goggles, singed hair, waistcoat of small tools",
    {
      model: "wide",
      tone: "pale",
      eyes: "green",
      hair: "white",
      style: "curls",
      beard: "moustache",
      age: "old",
    },
    (s) => {
      W.trousers(s, cloth(hex("5b4a3a")));
      W.shirt(s, cloth(C.cream), 7, 1);
      W.cuffs(s, leather(C.hide), 6, 3);
      W.vest(s, leather(hex("7a4f2c")), 2);
      s.art(
        ["body", "over", "front"],
        [0, 4],
        ["sbs..rbr", "sbs..rbr", "ddd..ddd"],
        { s: C.steel, b: C.brass, r: hex("b02a1c"), d: C.bark },
      );
      H.goggles(s, C.brass, hex("8fc6c0"), 1);
      W.belt(s, C.bark, C.brass, 10);
      W.boots(s, C.spruce, 4);
    },
  ),
];
