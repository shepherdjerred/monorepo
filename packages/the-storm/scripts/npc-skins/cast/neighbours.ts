/** Spawn's neighbours, each with a story in their clothes. */
import { ARMS } from "#npc-skins/canvas.ts";
import {
  cloth,
  hex,
  knit,
  patched,
  plaid,
  soaked,
  stripes,
  trimmed,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, look } from "./shared.ts";

export const NEIGHBOURS = [
  look(
    "mason",
    "Refugee's mended layers, borrowed shawl, bandaged hand",
    {
      model: "wide",
      tone: "tan",
      eyes: "hazel",
      hair: "brown",
      style: "short",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("5a5146")), 7, 0.25));
      W.shirt(s, cloth(hex("84765e")), 10, 1);
      W.patches(s, hex("6b7a78"), hex("94714a"));
      W.scarf(s, knit(hex("8a8f8c")), 5);
      s.ring(
        ["armR", "over"],
        [8, 11],
        stripes(C.cream, hex("c9bb9c"), 1, true),
      );
      W.belt(s, C.rope, C.rope, 10);
      W.boots(s, hex("4b3a2a"), 3);
    },
  ),
  look(
    "stanley",
    "Rumpled half-open shirt, ale stain, red eyes",
    {
      model: "wide",
      tone: "fair",
      eyes: "brown",
      hair: "brown",
      style: "fringe",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, cloth(hex("5c5040")));
      W.shirt(s, cloth(hex("b9ab8a")), 9, 3);
      W.vest(s, cloth(hex("5a4a52")), 4);
      s.art(["body", "base", "front"], [2, 6], ["ss.", "sss", ".s."], {
        s: hex("8f7448"),
      });
      s.ring(["armR", "base"], [5, 9], cloth(hex("d8a47f")));
      s.art(["head", "base", "front"], [0, 4], ["........", ".r....r."], {
        r: hex("c98570"),
      });
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "bridge-hobo",
    "Patchwork coat, fish hooks in the hat, rope belt",
    {
      model: "wide",
      tone: "olive",
      eyes: "grey",
      hair: "grey",
      style: "long",
      beard: "huge",
      age: "old",
    },
    (s) => {
      W.trousers(s, patched(cloth(hex("5d5444")), cloth(hex("6f5a42")), 0.35));
      W.shirt(s, cloth(hex("7a705c")), 10, 0);
      for (const part of ["body", ...ARMS] as const) {
        s.ring(
          [part, "base"],
          [0, 11],
          patched(
            patched(cloth(hex("6a5c46")), cloth(hex("5c6a58")), 0.3),
            cloth(hex("8a5a3e")),
            0.18,
          ),
        );
      }
      W.skirt(s, patched(cloth(hex("6a5c46")), cloth(hex("8a5a3e")), 0.25), 5);
      W.belt(s, C.rope, C.rope, 9);
      H.hat(s, cloth(hex("5b5a45")), hex("3d3c2e"), hex("47463a"));
      s.art(["head", "over", "front"], [1, 1], ["s..s.r"], {
        s: C.steel,
        r: C.brick,
      });
      s.ring(["legR", "base"], [10, 11], hex("8f8a78"));
      W.boots(s, hex("4b3a2a"), 2);
    },
  ),
  look(
    "walter",
    "Undyed wool robe, rope belt, ink stains, tremendous beard",
    {
      model: "wide",
      tone: "pale",
      eyes: "blue",
      hair: "white",
      style: "long",
      beard: "huge",
      bushy: true,
      age: "old",
    },
    (s) => {
      const robe = cloth(hex("7c7568"));
      W.trousers(s, robe);
      W.shirt(s, robe, 11, 0);
      W.skirt(s, soaked(trimmed(robe, hex("5a5348"), 10), 9, 0.15), 11);
      W.cuffs(s, cloth(hex("5a5348")), 8, 3);
      W.belt(s, C.rope, hex("e0c890"), 9);
      s.rect(["body", "over", "front"], [5, 10, 1, 2], C.rope);
      s.legs("over", "front", [5, 0, 1, 3], C.rope);
      s.art(["armR", "over", "front"], [0, 9], ["i.", "ii"], {
        i: hex("262a4a"),
      });
      W.boots(s, C.bark, 1);
    },
  ),
  look(
    "addison",
    "Striped nightshirt, blanket, dark circles",
    {
      model: "slim",
      tone: "warm",
      eyes: "hazel",
      hair: "chestnut",
      style: "long",
    },
    (s) => {
      const night = stripes(hex("dcd6c6"), hex("a9b4b6"), 1);
      W.trousers(s, night);
      W.shirt(s, night, 10, 1);
      W.skirt(s, night, 8);
      W.cloak(s, plaid(hex("7a4a3a"), hex("643a2d"), C.linen), { rows: 5 });
      s.rect(["body", "over", "front"], [0, 2, 1, 8], cloth(hex("643a2d")));
      s.rect(["body", "over", "front"], [7, 2, 1, 8], cloth(hex("643a2d")));
      s.art(["head", "base", "front"], [1, 5], ["dd..dd"], {
        d: hex("a9776a"),
      });
      W.boots(s, hex("8a7a66"), 2);
    },
  ),
  look(
    "iovita",
    "Deep moss hood, herb bundles and vials on the belt",
    {
      model: "slim",
      tone: "olive",
      eyes: "green",
      hair: "iron",
      style: "long",
      age: "old",
    },
    (s) => {
      const wrap = cloth(hex("46523a"));
      W.trousers(s, cloth(hex("3f3a30")));
      W.shirt(s, cloth(hex("6a6248")), 10, 0);
      W.skirt(s, soaked(cloth(hex("5a5340")), 7, 0.25), 9);
      W.cloak(s, wrap, { rows: 8, clasp: C.brass });
      H.hood(s, wrap);
      W.belt(s, C.bark, C.brass, 8);
      s.art(
        ["body", "over", "front"],
        [0, 9],
        ["gg.v.pgg", "gl.v.plg", "l......l"],
        {
          g: hex("6f9a4a"),
          l: hex("4d6b34"),
          v: hex("7aa7a0"),
          p: hex("8a5a86"),
        },
      );
      W.boots(s, C.bark, 3);
    },
  ),
  look(
    "edgar",
    "Heavy blanket shawl, fingerless mitts, ash on the knees",
    {
      model: "wide",
      tone: "pale",
      eyes: "grey",
      hair: "grey",
      style: "tonsure",
      beard: "short",
      age: "old",
    },
    (s) => {
      W.trousers(s, cloth(hex("5c5650")));
      for (const leg of ["legR", "legL"] as const) {
        s.rect([leg, "base", "front"], [0, 4, 4, 2], cloth(hex("8b8781")));
      }
      W.shirt(s, knit(hex("6d5f50")), 10, 0);
      const shawl = plaid(hex("7d6f5a"), hex("695c49"), hex("a38c62"));
      s.ring(["body", "over"], [0, 6], shawl);
      s.art(["body", "over", "front"], [3, 5], ["ss"], { s: hex("695c49") });
      s.rect(["body", "over", "back"], [1, 6, 6, 2], shawl);
      for (const arm of ARMS) {
        s.ring([arm, "over"], [0, 5], shawl);
        s.rect([arm, "over", "top"], [0, 0, 4, 4], shawl);
        s.ring([arm, "over"], [8, 10], knit(hex("4f4a45")));
      }
      W.boots(s, hex("6a5a48"), 3);
    },
  ),
];
