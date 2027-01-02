/** More of Spawn's neighbours: the second half of the group. */
import { ARMS } from "#npc-skins/canvas.ts";
import {
  cloth,
  fur,
  hex,
  knit,
  patched,
  soaked,
  stripes,
  trimmed,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, look } from "./shared.ts";

export const MORE_NEIGHBOURS = [
  look(
    "alger",
    "Shrine keeper's grey habit with plum trim, obsidian charm",
    {
      model: "wide",
      tone: "brown",
      eyes: "hazel",
      hair: "black",
      style: "bald",
      age: "old",
    },
    (s) => {
      const habit = cloth(hex("67635f"));
      W.trousers(s, habit);
      W.shirt(s, habit, 11, 0);
      W.skirt(s, trimmed(habit, C.plum, 9), 10);
      s.ring(["body", "over"], [0, 2], cloth(C.plum));
      s.rect(["body", "over", "front"], [3, 2, 2, 7], cloth(C.plum));
      s.legs("over", "front", [3, 0, 2, 9], cloth(C.plum));
      s.art(["body", "over", "front"], [3, 3], ["oo", "oh"], {
        o: hex("1d1526"),
        h: hex("8a5fb0"),
      });
      W.cuffs(s, C.plum, 10);
      W.belt(s, C.rope, C.rope, 9);
      W.boots(s, C.bark, 1);
    },
  ),
  look(
    "cade",
    "Cheese-yellow jerkin, crumbs, very content",
    {
      model: "wide",
      tone: "warm",
      eyes: "brown",
      hair: "blond",
      style: "fringe",
    },
    (s) => {
      W.trousers(s, cloth(hex("6b543a")));
      W.shirt(s, cloth(C.cream), 9, 1);
      const jerkin = cloth(hex("d0a23e"));
      W.vest(
        s,
        (at) =>
          (at.ring * 3 + at.y * 5) % 13 === 0 ? hex("a87c26") : jerkin(at),
        0,
      );
      s.art(["body", "over", "front"], [3, 0], ["ww", "ww"], { w: C.cream });
      W.belt(s, C.spruce, C.brass, 9);
      s.art(["legR", "over", "front"], [0, 0], ["yyy.", "yoy.", "yyyy"], {
        y: hex("e6bd52"),
        o: hex("a87c26"),
      });
      s.art(["head", "base", "front"], [1, 5], ["r....r", ".....y"], {
        r: hex("d98a68"),
        y: hex("e6bd52"),
      });
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "oswin",
    "Neat grey-blue tunic, bread bag, careful side parting",
    {
      model: "wide",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "short",
      beard: "short",
    },
    (s) => {
      const tunic = cloth(hex("66727a"));
      W.trousers(s, cloth(hex("57493a")));
      W.shirt(s, tunic, 10, 1);
      W.skirt(s, trimmed(tunic, C.cream, 3), 4);
      W.belt(s, C.spruce, C.brass, 9);
      W.satchel(s, C.linen, "right");
      s.art(["legL", "over", "left"], [0, 0], ["obob"], {
        o: hex("c98b3e"),
        b: hex("a86c2a"),
      });
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "fergus",
    "Shabby long coat held shut, something red inside",
    {
      model: "wide",
      tone: "fair",
      eyes: "grey",
      hair: "iron",
      style: "fringe",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("45403a")), 7, 0.25));
      W.shirt(s, cloth(hex("8b8068")), 10, 0);
      W.coat(s, patched(cloth(hex("54503f")), cloth(hex("625a44")), 0.2), {
        gap: 0,
        skirt: 9,
        sleeve: 11,
      });
      s.rect(["body", "over", "front"], [4, 1, 1, 11], hex("37342a"));
      s.art(["body", "over", "front"], [5, 6], ["rr", "wr", "rr"], {
        r: hex("b02a1c"),
        w: C.cream,
      });
      s.ring(["body", "over"], [0, 1], cloth(hex("3d3a2f")));
      W.gloves(s, hex("3d352b"), 1);
      W.boots(s, hex("3f3226"), 2);
    },
  ),
  look(
    "lenox",
    "Thick winter wool, fur collar and hat all year round",
    {
      model: "wide",
      tone: "pale",
      eyes: "blue",
      hair: "ginger",
      style: "short",
      beard: "full",
    },
    (s) => {
      W.trousers(s, cloth(hex("50483e")));
      W.shirt(s, knit(hex("6b5a4a")), 10, 0);
      W.coat(s, cloth(hex("5a4634")), { gap: 0, skirt: 6, sleeve: 10 });
      s.art(["body", "over", "front"], [3, 3], ["tt", "..", "tt", "..", "tt"], {
        t: C.oak,
      });
      const pelt = fur(hex("a8977a"));
      s.ring(["body", "over"], [0, 2], pelt);
      s.ring(["legR", "over"], [5, 6], pelt);
      s.ring(["legL", "over"], [5, 6], pelt);
      W.cuffs(s, pelt, 9, 2);
      W.boots(s, C.bark, 4);
      H.hat(s, cloth(hex("5a4634")), hex("a8977a"), hex("93836a"));
      s.ring(["head", "over"], [1, 3], pelt);
    },
  ),
  look(
    "leight",
    "Flashy cheap gold paint, curled moustache, chipped rings",
    {
      model: "wide",
      tone: "olive",
      eyes: "green",
      hair: "black",
      style: "short",
      beard: "moustache",
    },
    (s) => {
      W.trousers(s, cloth(hex("4a3a44")));
      W.shirt(s, cloth(C.cream), 10, 0);
      W.coat(s, patched(cloth(hex("c49a34")), cloth(hex("8a8279")), 0.12), {
        gap: 2,
        skirt: 6,
        sleeve: 9,
        lapel: C.plum,
      });
      s.art(["body", "over", "front"], [3, 0], ["ww", "ww", "w."], {
        w: C.cream,
      });
      W.cuffs(s, C.cream, 9);
      for (const arm of ARMS) {
        s.art([arm, "base", "front"], [0, 11], ["y.y"], { y: C.brass });
      }
      H.hat(s, cloth(C.plum), C.brass, hex("402c42"));
      W.boots(s, C.bark, 3, C.brass);
    },
  ),
  look(
    "bobert",
    "Crumbs, icing on the chin, a queasy green tint",
    {
      model: "wide",
      tone: "fair",
      eyes: "brown",
      hair: "brown",
      style: "crop",
    },
    (s) => {
      W.trousers(s, cloth(hex("5f5140")));
      W.shirt(s, stripes(hex("6f7f6a"), hex("cfc3a6"), 2, true), 8, 1);
      s.art(
        ["body", "base", "front"],
        [2, 3],
        ["c...", "..c.", ".c.c", "c..."],
        {
          c: C.cream,
        },
      );
      W.belt(s, C.spruce, C.brass, 10);
      s.art(["head", "base", "front"], [1, 5], ["gg..gg", "....pp", "...p.."], {
        g: hex("b7b183"),
        p: hex("eab6b4"),
      });
      W.boots(s, C.spruce, 3);
    },
  ),
];
