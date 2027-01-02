/** Market stalls and town trades. */
import {
  cloth,
  hex,
  knit,
  leather,
  patched,
  shade,
  soaked,
  stripes,
  trimmed,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, look } from "./shared.ts";

export const MARKET = [
  look(
    "reynold",
    "Canvas vest covered in pockets, coil of rope, torches",
    {
      model: "wide",
      tone: "fair",
      eyes: "blue",
      hair: "ginger",
      style: "short",
      beard: "full",
    },
    (s) => {
      W.trousers(s, cloth(hex("5c4b38")));
      W.shirt(s, cloth(hex("9a8f78")), 9, 1);
      W.vest(s, cloth(hex("7d6a45")), 2);
      s.art(
        ["body", "over", "front"],
        [0, 3],
        ["ddd..ddd", "pbp..pbp", "........", "ddd..ddd", "pbp..pbp"],
        { d: hex("54462c"), p: hex("927d54"), b: C.brass },
      );
      W.belt(s, C.spruce, C.steel, 10);
      s.art(["legR", "over", "right"], [0, 0], ["rrrr", "r..r", "rrrr"], {
        r: C.rope,
      });
      s.art(
        ["body", "over", "back"],
        [2, 2],
        ["y..y", "o..o", "o..o", "o..o"],
        {
          y: hex("f2b33a"),
          o: C.oak,
        },
      );
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "justy",
    "Green scarf, seed satchel, sprig tucked in the hair",
    {
      model: "slim",
      tone: "pale",
      eyes: "green",
      hair: "blond",
      style: "braid",
      freckles: true,
    },
    (s) => {
      W.trousers(s, cloth(hex("6a5a40")));
      W.shirt(s, cloth(C.linen), 7, 0);
      s.ring(["body", "base"], [5, 12], cloth(hex("7a6142")));
      s.art(
        ["body", "base", "front"],
        [1, 0],
        ["b....b", "b....b", "b....b", "b....b", "bbbbbb"],
        { b: hex("7a6142") },
      );
      W.cuffs(s, cloth(C.cream), 6);
      W.scarf(s, cloth(hex("557a3d")), 3);
      W.satchel(s, C.tan, "right");
      s.art(["head", "over", "left"], [1, 1], ["g.g", ".g."], {
        g: hex("6f9a4a"),
      });
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "vesper",
    "Charcoal coat with mismatched curios sewn on, plum lining",
    {
      model: "slim",
      tone: "pale",
      eyes: "grey",
      hair: "black",
      style: "fringe",
      lips: hex("7d3d4c"),
    },
    (s) => {
      W.trousers(s, cloth(hex("35323a")));
      W.shirt(s, cloth(C.plum), 10, 1);
      W.coat(s, cloth(hex("3d3b40")), {
        gap: 2,
        skirt: 8,
        sleeve: 10,
        lapel: hex("6b4a6e"),
      });
      s.art(
        ["body", "over", "front"],
        [0, 3],
        ["b......t", "........", "t......b", "........", "r......s"],
        { b: C.brass, t: C.teal, r: C.brick, s: C.steel },
      );
      W.cuffs(s, hex("6b4a6e"), 9);
      W.belt(s, C.bark, C.teal, 9);
      W.boots(s, C.soot, 3);
    },
  ),
  look(
    "sable",
    "Riding leathers, dust scarf, tall boots",
    {
      model: "wide",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "crop",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, cloth(hex("8a7a5c")));
      W.shirt(s, leather(hex("6a452b")), 10, 0);
      W.vest(s, leather(hex("51351f")), 2);
      W.scarf(s, cloth(hex("a8462f")), 1);
      W.gloves(s, C.bark, 4);
      W.belt(s, C.bark, C.steel, 9);
      s.art(["legL", "over", "left"], [1, 0], ["rr", "r.", "rr", ".r"], {
        r: C.rope,
      });
      W.boots(s, C.bark, 8, C.tan);
    },
  ),
  look(
    "malachi",
    "Floury whites, baker's cap, oven-warm cheeks",
    {
      model: "wide",
      tone: "fair",
      eyes: "brown",
      hair: "sandy",
      style: "short",
      beard: "moustache",
    },
    (s) => {
      W.trousers(s, cloth(hex("7a6b58")));
      W.shirt(s, cloth(hex("e6ddca")), 6, 1);
      W.cuffs(s, cloth(hex("f4eee0")), 5);
      W.apron(
        s,
        patched(cloth(hex("ded2b8")), cloth(hex("fbf8f0")), 0.25),
        C.tan,
        { bib: true, length: 6 },
      );
      W.boots(s, C.spruce, 3);
      s.rect(["head", "over", "top"], [0, 0, 8, 8], cloth(hex("f4eee0")));
      s.ring(["head", "over"], [0, 2], cloth(hex("f4eee0")));
      s.ring(["head", "over"], [2, 3], hex("cdbf9f"));
      s.art(["head", "base", "front"], [1, 5], ["r....r"], {
        r: hex("d98a68"),
      });
    },
  ),
  look(
    "bram",
    "Oxblood butcher's stripes, heavy apron, one leather sleeve",
    {
      model: "wide",
      tone: "tan",
      eyes: "grey",
      hair: "brown",
      style: "bald",
      beard: "short",
      bushy: true,
    },
    (s) => {
      W.trousers(s, cloth(hex("45403c")));
      W.shirt(s, stripes(hex("7d3329"), C.cream, 1), 5, 1);
      W.cuffs(s, cloth(C.cream), 4);
      W.apron(s, soaked(cloth(hex("c9bda2")), 8, 0.12), C.bark, {
        bib: true,
        length: 7,
      });
      s.art(["legL", "over", "front"], [0, 3], ["r.", "rr"], {
        r: hex("8a4236"),
      });
      s.ring(["armL", "base"], [5, 11], leather(C.hide));
      W.belt(s, C.bark, C.steel, 9);
      W.boots(s, C.soot, 5);
    },
  ),
  look(
    "corvin",
    "Navy pea coat, grey knit, flat cap",
    {
      model: "wide",
      tone: "olive",
      eyes: "grey",
      hair: "iron",
      style: "short",
      beard: "short",
      age: "old",
    },
    (s) => {
      W.trousers(s, cloth(hex("4d4a44")));
      W.shirt(s, knit(hex("8a8880")), 10, 0);
      W.coat(s, cloth(C.navy), {
        gap: 2,
        skirt: 4,
        sleeve: 10,
        lapel: shade(C.navy, 0.12),
      });
      s.art(
        ["body", "over", "front"],
        [2, 3],
        ["b..b", "....", "b..b", "....", "b..b"],
        { b: C.brass },
      );
      W.cuffs(s, shade(C.navy, 0.15), 9);
      W.boots(s, C.bark, 5, hex("6a5138"));
      H.hat(s, cloth(hex("3a3d42")), hex("2b2d31"), hex("25272b"));
    },
  ),
  look(
    "mira",
    "Tidy slate dress, teal steward's sash, ring of keys",
    {
      model: "slim",
      tone: "brown",
      eyes: "hazel",
      hair: "black",
      style: "bun",
    },
    (s) => {
      const dress = cloth(hex("5f656b"));
      W.trousers(s, dress);
      W.shirt(s, dress, 9, 1);
      W.skirt(s, trimmed(dress, C.cream, 8), 9);
      for (let y = 0; y < 9; y++) {
        s.rect(
          ["body", "over", "front"],
          [Math.min(6, y), y, 2, 1],
          cloth(C.teal),
        );
        s.rect(
          ["body", "over", "back"],
          [Math.max(0, 6 - y), y, 2, 1],
          cloth(C.teal),
        );
      }
      W.belt(s, C.spruce, C.brass, 9);
      s.art(["body", "over", "front"], [0, 10], ["kk", "k."], { k: C.brass });
      W.cuffs(s, C.cream, 8);
      W.boots(s, C.bark, 3);
    },
  ),
  look(
    "cassian",
    "Herald's quartered tabard in brick and wheat, feathered cap",
    {
      model: "wide",
      tone: "warm",
      eyes: "green",
      hair: "chestnut",
      style: "short",
      beard: "moustache",
    },
    (s) => {
      W.trousers(s, cloth(hex("5a4a38")));
      W.shirt(s, cloth(C.cream), 10, 0);
      W.tabard(
        s,
        (at) =>
          cloth(
            at.x < 4 === (at.part === "body" ? at.y < 6 : false)
              ? C.brick
              : hex("c39a45"),
          )(at),
        C.spruce,
        6,
      );
      W.belt(s, C.spruce, C.brass, 9);
      W.gloves(s, C.tan, 2);
      W.boots(s, C.spruce, 6, C.tan);
      H.hat(s, cloth(C.brick), hex("c39a45"), hex("6b2c24"));
      s.art(["head", "over", "left"], [2, 0], ["www.", ".www"], { w: C.cream });
    },
  ),
  look(
    "orion",
    "Drafting apron full of pencils, rolled blueprint on the back",
    {
      model: "wide",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "curls",
      beard: "short",
    },
    (s) => {
      W.trousers(s, cloth(hex("57503f")));
      W.shirt(s, cloth(hex("c8bda0")), 6, 1);
      W.cuffs(s, cloth(C.cream), 5);
      W.apron(s, cloth(hex("6a5a42")), C.spruce, { bib: true, length: 4 });
      s.art(
        ["body", "over", "front"],
        [2, 4],
        ["y.r.", "y.rw", "dddd", "dddd"],
        {
          y: C.wheat,
          r: C.brick,
          w: C.cream,
          d: hex("4f4230"),
        },
      );
      for (let n = 0; n < 7; n++) {
        s.rect(
          ["body", "over", "back"],
          [n, 8 - n, 2, 2],
          n === 0 || n === 6 ? C.cream : hex("4f7186"),
        );
      }
      H.spectacles(s, C.brass);
      W.boots(s, C.spruce, 3);
    },
  ),
  look(
    "pip",
    "Oversized courier's cap, mail satchel, short trousers",
    {
      model: "slim",
      tone: "fair",
      eyes: "blue",
      hair: "ginger",
      style: "short",
      freckles: true,
      age: "young",
    },
    (s) => {
      W.trousers(s, cloth(hex("6a5138")));
      for (const leg of ["legR", "legL"] as const) {
        s.ring([leg, "base"], [5, 9], stripes(C.cream, hex("b9ab8c"), 1, true));
      }
      W.shirt(s, cloth(C.cream), 8, 1);
      W.vest(s, cloth(hex("56694d")), 2);
      W.satchel(s, C.tan, "right");
      s.art(["legL", "over", "left"], [1, 0], ["w", "w"], { w: C.cream });
      W.boots(s, C.spruce, 3);
      H.hat(s, cloth(hex("56694d")), C.brass, hex("36442f"));
    },
  ),
];
