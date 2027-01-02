/** The Timber & Wool palette: Spawn's timber, cobble, wheat and fountain. */
import type { Paint, Rgb, Skin } from "#npc-skins/canvas.ts";
import { hex, strands } from "#npc-skins/materials.ts";
import {
  beard,
  hair,
  type HairStyle,
  type Identity,
  person,
} from "#npc-skins/head.ts";

export const C = {
  spruce: hex("4f3620"),
  bark: hex("38281b"),
  oak: hex("a07a46"),
  hide: hex("6b4528"),
  tan: hex("8b6b48"),
  cobble: hex("77787a"),
  slate: hex("4c5158"),
  soot: hex("2c2a2c"),
  teal: hex("1f9482"),
  cream: hex("eadcbd"),
  linen: hex("cfc3a6"),
  wheat: hex("cfa64a"),
  straw: hex("d8b560"),
  moss: hex("5d6b3c"),
  sage: hex("8b9a6b"),
  brick: hex("8c3b30"),
  navy: hex("27344f"),
  rope: hex("b79a66"),
  steel: hex("a4abb1"),
  mail: hex("80868b"),
  brass: hex("c99a3c"),
  plum: hex("5a3f5c"),
} satisfies Record<string, Rgb>;

export const TONE = {
  pale: hex("ecc3a0"),
  fair: hex("e0b08a"),
  warm: hex("d9a47b"),
  tan: hex("c08a62"),
  olive: hex("b57e55"),
  brown: hex("9a6743"),
  deep: hex("84553a"),
  dark: hex("6a4430"),
} satisfies Record<string, Rgb>;

export const HAIR = {
  black: hex("1d1715"),
  brown: hex("4a3020"),
  chestnut: hex("6b4226"),
  auburn: hex("8a3a1e"),
  ginger: hex("b35a26"),
  sandy: hex("a5804a"),
  blond: hex("c9a866"),
  grey: hex("8a8782"),
  iron: hex("4b4745"),
  white: hex("e9e7e1"),
} satisfies Record<string, Rgb>;

const EYES = {
  brown: hex("3a2416"),
  hazel: hex("6b5426"),
  green: hex("3f7d4e"),
  blue: hex("3d6ea6"),
  grey: hex("5d6b70"),
} satisfies Record<string, Rgb>;

export type Look = {
  /** The NPC id in server/owned/plugins/TheStorm/npcs. */
  id: string;
  /** What to see in the drawing. */
  note: string;
  model: Skin["model"];
  draw: () => Skin;
};

type Head = Omit<Identity, "skin" | "eyes" | "brow"> & {
  tone: keyof typeof TONE;
  eyes: keyof typeof EYES;
  hair: keyof typeof HAIR;
  style: HairStyle | "bald" | "tonsure";
  beard?: Parameters<typeof beard>[2];
};

/** One NPC: a head, then the clothes put on it in order. */
export function look(
  id: string,
  note: string,
  head: Head,
  clothes: (s: Skin) => unknown,
): Look {
  const draw = (): Skin => {
    const { tone, eyes, hair: color, style, beard: whiskers, ...rest } = head;
    const s = person({
      ...rest,
      skin: TONE[tone],
      eyes: EYES[eyes],
      brow: HAIR[color],
    });
    if (style === "tonsure") {
      const p: Paint = strands(HAIR[color]);
      s.rect(["head", "base", "back"], [0, 2, 8, 4], p);
      s.rect(["head", "base", "right"], [0, 2, 6, 3], p);
      s.rect(["head", "base", "left"], [2, 2, 6, 3], p);
    } else if (style !== "bald") {
      hair(s, HAIR[color], style);
    }
    if (whiskers !== undefined) {
      beard(s, HAIR[color], whiskers);
    }
    clothes(s);
    return s;
  };
  return { id, note, model: head.model, draw };
}
