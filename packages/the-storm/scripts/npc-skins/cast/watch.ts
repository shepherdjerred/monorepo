/** The Storm Watch: fourteen people, loosely sharing padding, leather and one teal mark. */
import { ARMS } from "#npc-skins/canvas.ts";
import {
  cloth,
  fur,
  hex,
  knit,
  leather,
  mail,
  plate,
  shade,
  soaked,
  stripes,
} from "#npc-skins/materials.ts";
import * as H from "#npc-skins/head.ts";
import * as W from "#npc-skins/wardrobe.ts";
import { C, HAIR, look } from "./shared.ts";

const quilt = (a: string, b: string) => stripes(hex(a), hex(b), 1);
const steel = hex("8f969c");

export const WATCH = [
  look(
    "guard-captain",
    "Breastplate over a gambeson, brass bolt, grey half-cloak",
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
      W.trousers(s, cloth(hex("3f3b38")));
      W.shirt(s, quilt("6e6351", "5b513f"), 10, 0);
      W.gloves(s, C.bark, 3);
      W.boots(s, C.bark, 6, C.steel);
      W.skirt(s, mail(hex("777d82")), 4);
      W.cloak(s, cloth(hex("4c4f55")), { rows: 7, clasp: C.brass });
      s.rect(["body", "over", "front"], [0, 2, 8, 8], plate(steel));
      s.art(["body", "over", "front"], [2, 3], W.BOLT, { b: C.brass });
      W.pauldrons(s, plate(steel), 4, C.brass);
      W.belt(s, C.bark, C.teal, 9);
    },
  ),
  look(
    "east-guard",
    "Quilted gambeson, kettle helm, teal armband, old scar",
    {
      model: "wide",
      tone: "brown",
      eyes: "brown",
      hair: "black",
      style: "short",
      beard: "stubble",
      scar: true,
    },
    (s) => {
      const g = quilt("8d7a58", "776546");
      W.trousers(s, cloth(hex("55493a")));
      W.shirt(s, g, 10, 0);
      W.gloves(s, C.spruce, 3);
      W.skirt(s, g, 4);
      s.ring(["body", "over"], [0, 2], mail(C.mail));
      W.pauldrons(s, mail(C.mail), 3);
      W.strap(s, C.spruce, "left");
      W.belt(s, C.spruce, C.steel, 9);
      W.boots(s, C.spruce, 5);
      H.helmet(s, C.cobble, { rim: hex("5b5c5e") });
      s.ring(["armL", "over"], [3, 5], cloth(C.teal));
    },
  ),
  look(
    "west-guard",
    "Hide jerkin, teal neckerchief, woodland green",
    {
      model: "wide",
      tone: "fair",
      eyes: "green",
      hair: "ginger",
      style: "short",
      beard: "full",
    },
    (s) => {
      W.trousers(s, cloth(hex("4d4a38")));
      W.shirt(s, cloth(hex("66704c")), 10, 0);
      W.vest(s, leather(C.hide), 0);
      s.art(["body", "over", "front"], [3, 3], ["lx", "xl", "lx", "xl", "lx"], {
        l: C.rope,
        x: C.bark,
      });
      W.skirt(s, leather(C.hide), 3);
      W.scarf(s, cloth(C.teal), 1);
      W.cuffs(s, leather(C.spruce), 6, 4);
      W.belt(s, C.bark, C.steel, 9);
      W.boots(s, C.bark, 6);
    },
  ),
  look(
    "market-guard",
    "Brick-red gambeson, coin-thief's whistle, kettle helm",
    {
      model: "wide",
      tone: "deep",
      eyes: "brown",
      hair: "black",
      style: "crop",
      beard: "moustache",
    },
    (s) => {
      const g = quilt("81473a", "6d3a2f");
      W.trousers(s, cloth(hex("4c433a")));
      W.shirt(s, g, 10, 0);
      W.skirt(s, g, 4);
      s.art(
        ["body", "over", "front"],
        [2, 0],
        ["t..t", "t..t", ".tt.", ".b.."],
        {
          t: C.teal,
          b: C.brass,
        },
      );
      W.gloves(s, C.tan, 3);
      W.belt(s, C.bark, C.brass, 9);
      W.pouch(s, C.tan, "right");
      W.boots(s, C.bark, 5);
      H.helmet(s, C.cobble, { rim: C.brass });
    },
  ),
  look(
    "tavern-guard",
    "Off-duty: open collar, loosened padding, no helmet",
    {
      model: "slim",
      tone: "warm",
      eyes: "hazel",
      hair: "chestnut",
      style: "bun",
    },
    (s) => {
      W.trousers(s, cloth(hex("5a4b3b")));
      W.shirt(s, cloth(C.cream), 7, 2);
      W.cuffs(s, cloth(C.linen), 6);
      W.vest(s, quilt("7c6a4c", "68583d"), 4);
      s.ring(["armL", "over"], [2, 4], cloth(C.teal));
      W.belt(s, C.spruce, C.steel, 9);
      W.boots(s, C.spruce, 5, C.tan);
    },
  ),
  look(
    "windmill-guard",
    "Straw-coloured padding, wide straw hat over a mail coif",
    {
      model: "wide",
      tone: "tan",
      eyes: "blue",
      hair: "sandy",
      style: "crop",
      beard: "short",
    },
    (s) => {
      const g = quilt("b39a5e", "9c8449");
      W.trousers(s, cloth(hex("665539")));
      W.shirt(s, g, 10, 0);
      W.skirt(s, g, 5);
      s.ring(["body", "over"], [0, 2], mail(C.mail));
      W.belt(s, C.spruce, C.teal, 9);
      W.gloves(s, C.tan, 3);
      W.boots(s, C.spruce, 4);
      s.rect(["head", "over", "back"], [0, 3, 8, 5], mail(C.mail));
      s.rect(["head", "over", "right"], [0, 3, 6, 5], mail(C.mail));
      s.rect(["head", "over", "left"], [2, 3, 6, 5], mail(C.mail));
      H.hat(s, cloth(C.straw), C.teal, hex("b8923f"));
    },
  ),
  look(
    "north-guard",
    "Fur mantle, nasal helm, frost-pale beard",
    {
      model: "wide",
      tone: "pale",
      eyes: "blue",
      hair: "white",
      style: "short",
      beard: "full",
      age: "old",
    },
    (s) => {
      W.trousers(s, cloth(hex("4a4d52")));
      W.shirt(s, knit(hex("6a7178")), 10, 0);
      s.ring(["body", "over"], [3, 12], leather(hex("5a4a3a")));
      W.skirt(s, leather(hex("5a4a3a")), 4);
      const pelt = fur(hex("9a9286"));
      s.ring(["body", "over"], [0, 3], pelt);
      for (const arm of ARMS) {
        s.ring([arm, "over"], [0, 3], pelt);
        s.rect([arm, "over", "top"], [0, 0, 4, 4], pelt);
      }
      H.beardOver(s, HAIR.white);
      W.belt(s, C.bark, C.teal, 9);
      W.gloves(s, C.bark, 4);
      W.boots(s, C.bark, 6, hex("9a9286"));
      H.helmet(s, steel, { nasal: true });
    },
  ),
  look(
    "southeast-guard",
    "Full mail shirt, oak-brown surcoat, long dark braid",
    {
      model: "slim",
      tone: "dark",
      eyes: "hazel",
      hair: "black",
      style: "braid",
    },
    (s) => {
      W.trousers(s, cloth(hex("463d33")));
      W.shirt(s, mail(C.mail), 10, 0);
      W.tabard(s, cloth(hex("7a5a38")), hex("5d4329"), 5);
      s.art(["body", "over", "front"], [2, 3], W.BOLT, { b: C.teal });
      H.braid(s, HAIR.black, C.teal);
      W.belt(s, C.bark, C.steel, 9);
      W.gloves(s, C.spruce, 3);
      W.boots(s, C.spruce, 5);
    },
  ),
  look(
    "gate-guard",
    "The formal one: teal tabard, polished helm, white gloves",
    {
      model: "wide",
      tone: "warm",
      eyes: "grey",
      hair: "brown",
      style: "short",
    },
    (s) => {
      W.trousers(s, cloth(hex("4b4740")));
      W.shirt(s, mail(hex("8d9499")), 10, 0);
      W.tabard(s, cloth(hex("24776a")), C.cream, 6);
      s.art(["body", "over", "front"], [2, 2], W.BOLT, { b: C.cream });
      W.pauldrons(s, plate(steel), 3);
      W.belt(s, C.spruce, C.brass, 9);
      W.gloves(s, C.cream, 3);
      W.boots(s, C.bark, 6, C.steel);
      H.helmet(s, C.steel, { rim: C.brass, crest: C.teal });
    },
  ),
  look(
    "shop-guard",
    "Slate coat, notebook, teal cap: more constable than soldier",
    {
      model: "slim",
      tone: "pale",
      eyes: "brown",
      hair: "auburn",
      style: "bun",
      freckles: true,
    },
    (s) => {
      W.trousers(s, cloth(hex("4a4640")));
      W.shirt(s, cloth(C.linen), 10, 0);
      W.coat(s, cloth(C.slate), { gap: 0, skirt: 4, sleeve: 10 });
      s.art(
        ["body", "over", "front"],
        [2, 1],
        ["b..b", "....", "b..b", "....", "b..b"],
        { b: C.brass },
      );
      s.art(["body", "over", "front"], [5, 6], ["ww", "ww"], { w: C.cream });
      W.belt(s, C.spruce, C.brass, 9);
      W.cuffs(s, C.teal, 9);
      W.boots(s, C.bark, 5);
      H.hat(s, cloth(hex("24776a")), C.brass, hex("174d45"));
    },
  ),
  look(
    "harbor-guard",
    "Ochre oilskin over mail, sea boots",
    {
      model: "wide",
      tone: "olive",
      eyes: "grey",
      hair: "iron",
      style: "curls",
      beard: "short",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("45494c")), 5, 0.25));
      W.shirt(s, mail(C.mail), 10, 0);
      W.coat(s, leather(hex("a57a34")), { gap: 4, skirt: 7, sleeve: 9 });
      W.scarf(s, cloth(C.teal), 0);
      W.belt(s, C.rope, C.steel, 9);
      W.boots(s, hex("34322f"), 7, hex("4c4a46"));
      W.gloves(s, C.bark, 2);
    },
  ),
  look(
    "shop-outrider",
    "Chestnut riding coat to match the horse, teal scarf",
    {
      model: "slim",
      tone: "brown",
      eyes: "green",
      hair: "chestnut",
      style: "long",
    },
    (s) => {
      W.trousers(s, cloth(hex("9a8b6c")));
      W.shirt(s, quilt("85734f", "70603f"), 10, 0);
      W.coat(s, leather(hex("7a4526")), { gap: 2, skirt: 6, sleeve: 9 });
      W.scarf(s, cloth(C.teal), 3);
      W.belt(s, C.bark, C.brass, 9);
      W.gloves(s, C.spruce, 4);
      W.boots(s, C.bark, 8, C.tan);
    },
  ),
  look(
    "west-outrider",
    "Mud-spattered road cloak, leather cap, map case",
    {
      model: "wide",
      tone: "fair",
      eyes: "hazel",
      hair: "brown",
      style: "short",
      beard: "short",
    },
    (s) => {
      W.trousers(s, soaked(cloth(hex("5f5440")), 6, 0.3));
      W.shirt(s, leather(hex("5b432c")), 10, 0);
      W.cloak(s, soaked(cloth(hex("5e6650")), 8, 0.3), {
        rows: 6,
        clasp: C.teal,
      });
      W.strap(s, C.bark, "right");
      s.art(["legR", "over", "right"], [1, 0], ["tt", "ww", "ww", "tt"], {
        t: C.bark,
        w: C.linen,
      });
      W.belt(s, C.bark, C.steel, 9);
      W.gloves(s, C.bark, 4);
      W.boots(s, C.spruce, 8, shade(C.spruce, 0.2));
      H.hat(s, leather(C.hide), C.bark, C.spruce);
    },
  ),
  look(
    "east-outrider",
    "Black riding leathers, polished plate, brass trim",
    {
      model: "wide",
      tone: "dark",
      eyes: "brown",
      hair: "black",
      style: "curls",
      beard: "stubble",
    },
    (s) => {
      W.trousers(s, cloth(hex("3a3633")));
      W.shirt(s, leather(hex("3b322c")), 10, 0);
      s.rect(["body", "over", "front"], [0, 1, 8, 7], plate(steel));
      s.rect(
        ["body", "over", "back"],
        [0, 1, 8, 7],
        plate(shade(steel, -0.15)),
      );
      s.ring(["body", "over"], [7, 8], C.brass);
      W.pauldrons(s, plate(steel), 3, C.brass);
      s.art(["body", "over", "front"], [5, 2], ["t", "t"], { t: C.teal });
      W.belt(s, C.soot, C.brass, 9);
      W.gloves(s, C.soot, 4);
      W.boots(s, C.soot, 8, C.brass);
    },
  ),
];
