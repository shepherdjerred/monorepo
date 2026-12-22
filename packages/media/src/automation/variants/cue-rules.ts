export type VariantCueRule = {
  label: string;
  pattern: RegExp;
  suppress?: readonly string[];
};

export const VARIANT_CUE_RULES: readonly VariantCueRule[] = [
  {
    label: "Peacock Superfan",
    pattern: /\bpeacock[\s._-]+superfan\b/iu,
    suppress: ["Peacock", "Superfan"],
  },
  { label: "Director's Cut", pattern: /\bdirector(?:'|’)?s[\s._-]+cut\b/iu },
  { label: "Final Cut", pattern: /\bfinal[\s._-]+cut\b/iu },
  { label: "Ultimate Cut", pattern: /\bultimate[\s._-]+(?:cut|edition)\b/iu },
  {
    label: "Collector's Edition",
    pattern: /\bcollector(?:'|’)?s[\s._-]+edition\b/iu,
  },
  { label: "Special Edition", pattern: /\bspecial[\s._-]+edition\b/iu },
  { label: "Alternate Cut", pattern: /\balternate[\s._-]+(?:cut|edition)\b/iu },
  { label: "Open Matte", pattern: /\bopen[\s._-]+matte\b/iu },
  { label: "Fan Edit", pattern: /\bfan[\s._-]+edit\b/iu },
  { label: "Extended", pattern: /\bextended(?:[\s._-]+(?:cut|edition))?\b/iu },
  { label: "Unrated", pattern: /\bunrated(?:[\s._-]+(?:cut|edition))?\b/iu },
  {
    label: "IMAX",
    pattern: /\bimax(?:[\s._-]+(?:enhanced|edition|version))?\b/iu,
  },
  {
    label: "Theatrical",
    pattern: /\btheatrical(?:[\s._-]+(?:cut|edition))?\b/iu,
  },
  { label: "Superfan", pattern: /\bsuperfan(?:[\s._-]+episodes?)?\b/iu },
  { label: "Peacock", pattern: /\bpeacock(?:[\s._-]+(?:cut|edition))?\b/iu },
  {
    label: "Criterion",
    pattern: /\bcriterion(?:[\s._-]+(?:collection|edition))?\b/iu,
  },
  { label: "Uncensored", pattern: /\buncensored\b/iu },
  { label: "Remastered", pattern: /\bremastered\b/iu },
  { label: "3D", pattern: /(?:^|[\s._([{-])3d(?:$|[\s._)\]}|-])/iu },
];
