/** Trainers and the people who run Spawn's services. */
import { ARMS } from "#npc-skins/canvas.ts";
import {
  cloth,
  hex,
  knit,
  leather,
  plaid,
  shade,
  soaked,
  stripes,
  trimmed,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, HAIR, look, TONE } from "./shared.ts";

export const SERVICES = [
  look(
    "stan",
    "Merchant's brown doublet, ledger under the belt, coin pouch",
    {
      model: "wide",
      tone: "fair",
      eyes: "hazel",
      hair: "brown",
      style: "short",
      beard: "moustache",
    },
    (s) => {
      W.trousers(s, cloth(hex("4a4038")));
      W.shirt(s, cloth(C.cream), 10, 1);
      W.vest(s, stripes(hex("74502f"), hex("66452a"), 1), 2);
      W.belt(s, C.bark, C.brass, 9);
      W.pouch(s, C.tan, "right");
      s.art(["body", "over", "front"], [0, 8], ["lll", "lpl", "lll"], {
        l: C.brick,
        p: C.cream,
      });
      W.cuffs(s, C.brass, 9);
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "darren",
    "Redstone-stained gloves, tool belt, brass goggles pushed up",
    {
      model: "wide",
      tone: "olive",
      eyes: "brown",
      hair: "black",
      style: "short",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, leather(hex("5a4632")));
      W.shirt(s, cloth(hex("8d8672")), 5, 1);
      W.cuffs(s, cloth(C.linen), 4);
      W.vest(s, leather(hex("5b4330")), 4);
      W.gloves(s, hex("7a3a2a"), 4);
      for (const arm of ARMS) {
        s.art([arm, "base", "front"], [0, 9], ["r..", ".r.", "rr."], {
          r: hex("c0281c"),
        });
      }
      W.belt(s, C.bark, C.brass, 9);
      s.art(["body", "over", "front"], [0, 10], ["s.b..s.b", "s.b..s.b"], {
        s: C.steel,
        b: C.oak,
      });
      H.goggles(s, C.brass, hex("8fc6c0"), 1);
      W.boots(s, C.spruce, 5);
    },
  ),
  look(
    "lynn",
    "Storm-blue wool robe, silver sash, one teal charm",
    { model: "slim", tone: "pale", eyes: "blue", hair: "black", style: "long" },
    (s) => {
      const robe = cloth(hex("465a72"));
      W.trousers(s, robe);
      W.shirt(s, robe, 11, 1);
      W.skirt(s, trimmed(robe, hex("aeb6bd"), 10), 11);
      W.cuffs(s, hex("aeb6bd"), 9);
      W.belt(s, hex("aeb6bd"), C.teal, 8);
      s.art(["body", "over", "front"], [2, 0], ["c..c", ".cc.", ".tt."], {
        c: hex("aeb6bd"),
        t: C.teal,
      });
      s.legs("over", "front", [3, 0, 2, 6], cloth(hex("93a0ab")));
      W.boots(s, C.bark, 1);
    },
  ),
  look(
    "aldric",
    "Burgundy robe of office, fur collar, brass chain",
    {
      model: "wide",
      tone: "dark",
      eyes: "brown",
      hair: "grey",
      style: "crop",
      beard: "short",
      age: "old",
    },
    (s) => {
      const robe = cloth(hex("6e3232"));
      W.trousers(s, robe);
      W.shirt(s, robe, 11, 0);
      W.skirt(s, trimmed(robe, C.brass, 9), 10);
      s.ring(["body", "over"], [0, 2], knit(hex("b3a486")));
      s.art(
        ["body", "over", "front"],
        [1, 2],
        ["b....b", "b....b", ".b..b.", "..bb..", "..bb.."],
        { b: C.brass },
      );
      W.cuffs(s, knit(hex("b3a486")), 9, 2);
      W.belt(s, C.bark, C.brass, 9);
      W.boots(s, C.bark, 2);
    },
  ),
  look(
    "braxton",
    "Emerald waistcoat, sleeve garters, spectacles",
    {
      model: "wide",
      tone: "pale",
      eyes: "green",
      hair: "grey",
      style: "tonsure",
      beard: "moustache",
      age: "old",
    },
    (s) => {
      W.trousers(s, stripes(hex("45413d"), hex("3b3835"), 1));
      W.shirt(s, cloth(C.cream), 11, 0);
      W.vest(s, cloth(hex("2f6b46")), 0);
      s.art(
        ["body", "over", "front"],
        [3, 1],
        ["ww", "ww", "b.", "..", "b.", "..", "b."],
        { w: C.cream, b: C.brass },
      );
      s.art(["body", "over", "front"], [4, 7], ["cc.", "..c"], { c: C.brass });
      for (const arm of ARMS) {
        s.ring([arm, "over"], [4, 5], C.soot);
      }
      H.spectacles(s, C.brass);
      W.boots(s, C.soot, 2);
    },
  ),
  look(
    "nat",
    "Rolled sleeves, oak-brown waistcoat, linen apron, bar towel",
    {
      model: "slim",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "curls",
      lips: hex("6b332c"),
    },
    (s) => {
      W.trousers(s, cloth(hex("4a4038")));
      W.shirt(s, cloth(C.linen), 5, 2);
      W.cuffs(s, cloth(C.cream), 4, 2);
      W.vest(s, cloth(hex("6d4526")), 2);
      W.apron(s, cloth(hex("d9ceb4")), C.tan, { bib: false, length: 7 });
      s.rect(["body", "over", "front"], [6, 9, 1, 3], cloth(C.brick));
      W.boots(s, C.bark, 4);
    },
  ),
  look(
    "thomas",
    "Scorched hide apron, bare arms, soot to the elbow",
    {
      model: "wide",
      tone: "tan",
      eyes: "brown",
      hair: "iron",
      style: "bald",
      beard: "full",
      bushy: true,
    },
    (s) => {
      const sooty = shade(TONE.tan, -0.45);
      W.trousers(s, cloth(hex("3e3934")));
      W.shirt(s, cloth(hex("8b8171")), 2, 2);
      W.apron(s, soaked(leather(C.hide), 8, 0.3), C.bark, {
        bib: true,
        length: 7,
      });
      for (const arm of ARMS) {
        s.ring([arm, "base"], [7, 11], (at) =>
          at.ring % 3 === 0 || at.y > 9 ? sooty : undefined,
        );
      }
      W.gloves(s, C.bark, 2);
      W.belt(s, C.bark, C.steel, 9);
      W.boots(s, C.soot, 5);
      s.art(["head", "base", "front"], [5, 5], ["s.", "ss"], {
        s: shade(TONE.tan, -0.4),
      });
    },
  ),
  look(
    "anna",
    "Cream blouse, laced moss bodice, teal hair tie",
    {
      model: "slim",
      tone: "warm",
      eyes: "green",
      hair: "auburn",
      style: "braid",
      lips: hex("b4574a"),
    },
    (s) => {
      W.trousers(s, cloth(hex("6b5138")));
      W.shirt(s, cloth(C.cream), 9, 1);
      W.skirt(s, trimmed(cloth(hex("7a5c3c")), C.cream, 8), 9);
      s.ring(["body", "over"], [4, 11], cloth(C.moss));
      s.art(
        ["body", "over", "front"],
        [3, 4],
        ["lx", "xl", "lx", "xl", "lx", "xl"],
        { l: C.cream, x: shade(C.moss, -0.35) },
      );
      W.belt(s, C.spruce, C.brass, 11);
      W.boots(s, C.spruce, 3);
      W.cuffs(s, C.cream, 8);
      H.braid(s, HAIR.auburn, C.teal);
    },
  ),
  look(
    "quest-board",
    "Long coat pinned with notices, pencil behind the ear",
    {
      model: "slim",
      tone: "brown",
      eyes: "hazel",
      hair: "chestnut",
      style: "bun",
    },
    (s) => {
      W.trousers(s, cloth(hex("54493b")));
      W.shirt(s, plaid(hex("a39070"), C.linen, hex("7a5c3c")), 10, 1);
      W.coat(s, cloth(hex("6a5138")), { gap: 2, skirt: 7, sleeve: 9 });
      s.art(
        ["body", "over", "front"],
        [0, 3],
        ["ww....ww", "wr....rw", "......ww", "ww......", "rw......"],
        { w: C.cream, r: C.brick },
      );
      s.art(["legL", "over", "front"], [1, 1], ["ww", "wr", "ww"], {
        w: C.cream,
        r: C.teal,
      });
      s.art(["head", "over", "left"], [1, 3], ["yyyo"], {
        y: C.wheat,
        o: C.soot,
      });
      W.boots(s, C.spruce, 4);
    },
  ),
  look(
    "skywright",
    "Sky-blue flying coat, white scarf, glass goggles, Skyglass shard on a cord",
    {
      model: "slim",
      tone: "brown",
      eyes: "grey",
      hair: "white",
      style: "short",
      freckles: true,
    },
    (s) => {
      W.trousers(s, leather(hex("5a4632")));
      W.shirt(s, cloth(C.linen), 10, 1);
      W.coat(s, cloth(hex("6f9dbd")), {
        gap: 2,
        skirt: 5,
        sleeve: 9,
        lapel: hex("4f7893"),
      });
      W.scarf(s, knit(hex("f0ece0")), 5);
      s.art(["body", "over", "front"], [3, 3], ["gG", "Gg", ".G"], {
        g: hex("d8fbff"),
        G: hex("7fdbe6"),
      });
      W.belt(s, C.bark, C.brass, 9);
      W.gloves(s, C.hide, 3);
      H.goggles(s, C.brass, hex("bdf3f7"), 1);
      W.boots(s, C.spruce, 5, C.tan);
    },
  ),
];
