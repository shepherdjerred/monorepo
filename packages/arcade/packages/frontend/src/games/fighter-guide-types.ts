export type PracticeMove =
  | "neutralSpecial"
  | "sideSpecial"
  | "upSpecial"
  | "downSpecial"
  | "jump"
  | "jab"
  | "grab"
  | "forwardTilt"
  | "upTilt"
  | "downTilt"
  | "forwardSmash"
  | "upSmash"
  | "downSmash"
  | "dashAttack"
  | "neutralAir"
  | "forwardAir"
  | "backAir"
  | "upAir"
  | "downAir"
  | "upThrow"
  | "downThrow"
  | "forwardThrow"
  | "backThrow";

type Sequence = readonly [
  first: PracticeMove,
  next: PracticeMove,
  situation: string,
];

export type FighterGuide = {
  readonly specials: readonly [string, string, string, string];
  readonly recovery: string;
  readonly sequences: readonly [Sequence, Sequence];
};

export function fighterGuide(
  specials: FighterGuide["specials"],
  recovery: string,
  first: Sequence,
  second: Sequence,
): FighterGuide {
  return { specials, recovery, sequences: [first, second] };
}
