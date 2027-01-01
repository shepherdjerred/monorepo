/** NPCs who are only in town while their event runs. */
import {
  cloth,
  fur,
  hex,
  knit,
  patched,
  shade,
  stripes,
  trimmed,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, look } from "./shared.ts";

/** The open weave of a bee veil. */
const veil = (at: { ring: number; y: number }) =>
  (at.ring + at.y) % 2 === 0 ? hex("57503f") : undefined;

export const SEASONAL = [
  look(
    "seasonal-chick-keeper",
    "Chick-yellow shawl, feathers, egg basket apron",
    {
      model: "slim",
      tone: "warm",
      eyes: "brown",
      hair: "chestnut",
      style: "braid",
      freckles: true,
    },
    (s) => {
      W.trousers(s, cloth(hex("6b5a42")));
      W.shirt(s, cloth(C.cream), 8, 1);
      W.skirt(s, trimmed(cloth(hex("8a7350")), C.cream, 8), 9);
      W.apron(s, cloth(C.linen), C.tan, { bib: false, length: 5 });
      s.ring(["body", "over"], [0, 4], knit(hex("e2bd55")));
      s.art(["body", "over", "front"], [2, 9], ["eoee", "bbbb", "bbbb"], {
        e: hex("f2e8d2"),
        o: hex("9fc0c4"),
        b: C.tan,
      });
      s.art(["head", "over", "left"], [2, 1], ["f.", "ff"], {
        f: hex("f4d978"),
      });
      H.braid(s, hex("6b4226"), hex("e2bd55"));
      W.boots(s, C.spruce, 3);
    },
  ),
  look(
    "seasonal-beekeeper",
    "Veiled straw hat, smoke-stained whites, honey stripes",
    {
      model: "wide",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "crop",
    },
    (s) => {
      W.trousers(s, cloth(hex("cbbf9f")));
      W.shirt(
        s,
        patched(cloth(hex("ddd2b5")), cloth(hex("c2b593")), 0.2),
        10,
        0,
      );
      W.scarf(s, stripes(hex("d9a22e"), hex("4a3620"), 1), 3);
      W.belt(s, C.spruce, C.brass, 9);
      W.gloves(s, C.tan, 4);
      W.boots(s, C.hide, 5);
      s.rect(["head", "over", "right"], [0, 3, 8, 5], veil);
      s.rect(["head", "over", "left"], [0, 3, 8, 5], veil);
      s.rect(["head", "over", "back"], [0, 3, 8, 5], veil);
      s.art(
        ["head", "over", "front"],
        [0, 3],
        ["v......v", "v......v", "v......v", ".v....v.", "v.v.v.v."],
        { v: hex("57503f") },
      );
      H.hat(s, cloth(C.straw), hex("4a3620"), hex("b8923f"));
    },
  ),
  look(
    "winter-vigil",
    "Snow-grey cloak, fur hood, ember-lit lantern badge",
    {
      model: "wide",
      tone: "olive",
      eyes: "hazel",
      hair: "grey",
      style: "short",
      beard: "full",
      age: "old",
    },
    (s) => {
      const wrap = cloth(hex("6f7f8c"));
      W.trousers(s, cloth(hex("4a4e54")));
      W.shirt(s, knit(hex("8a7f6c")), 10, 0);
      W.skirt(s, trimmed(cloth(hex("59656f")), hex("e8e4da"), 8), 9);
      W.cloak(s, wrap, { rows: 9, clasp: C.brass });
      H.hood(s, wrap);
      const pelt = fur(hex("e0dbcf"));
      s.rect(["head", "over", "front"], [0, 1, 8, 1], pelt);
      s.rect(["head", "over", "front"], [0, 1, 1, 7], pelt);
      s.rect(["head", "over", "front"], [7, 1, 1, 7], pelt);
      s.ring(["body", "over"], [0, 1], pelt);
      H.beardOver(s, hex("8a8782"));
      s.art(["body", "over", "front"], [3, 4], ["ss", "yo", "oy", "ss"], {
        s: C.soot,
        y: hex("ffd978"),
        o: hex("f29a38"),
      });
      W.cuffs(s, pelt, 9);
      W.belt(s, C.bark, C.brass, 9);
      W.gloves(s, shade(C.hide, -0.1), 2);
      W.boots(s, C.bark, 4, hex("e0dbcf"));
    },
  ),
];
