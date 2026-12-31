/**
 * Number formatting, stat naming, and RenderedPart string formatting for
 * ability-facts generation.
 */

/**
 * Bin values are float32 serialized through float64 (0.699999988079071 for
 * 0.7), and calculation rendering multiplies them, which compounds the noise
 * (0.9 × 250.00001 → 224.99999). Snap to the fewest decimal places that stays
 * within a strictly relative float32-noise tolerance of the original.
 */
export function cleanNumber(value: number): number {
  const tolerance = 1e-6 * Math.abs(value);
  for (let decimals = 0; decimals <= 10; decimals++) {
    const factor = 10 ** decimals;
    const rounded = Math.round(value * factor) / factor;
    if (Math.abs(rounded - value) <= tolerance) {
      return rounded;
    }
  }
  return value;
}

function formatNumber(value: number): string {
  return String(cleanNumber(value));
}

/** "300/475/650", collapsed to "300" when constant across ranks. */
export function formatRankValues(values: readonly number[]): string {
  const cleaned = values.map((entry) => cleanNumber(entry));
  const first = cleaned[0];
  if (first !== undefined && cleaned.every((entry) => entry === first)) {
    return String(first);
  }
  return cleaned.join("/");
}

/**
 * `mStat` id → spoken name. Pinned empirically from self-documenting DataValue
 * names in live 16.16 bins. An id not in this table makes its calculation
 * unresolvable — never guessed.
 */
export const STAT_NAMES: Readonly<Record<number, string>> = {
  0: "AP",
  1: "Armor",
  2: "AD",
  4: "Attack Speed",
  6: "Magic Resist",
  7: "Move Speed",
  8: "Crit Chance",
  9: "Crit Damage",
  12: "Health",
  29: "Lethality",
};

const STAT_FORMULA_PREFIXES: Readonly<Record<number, string>> = {
  0: "",
  1: "base ",
  2: "bonus ",
};

export function statLabel(stat: number, formula: number): string | undefined {
  const name = STAT_NAMES[stat];
  const prefix = STAT_FORMULA_PREFIXES[formula];
  if (name === undefined || prefix === undefined) {
    return undefined;
  }
  if (stat === 12 && formula === 0) {
    return "max Health";
  }
  return `${prefix}${name}`;
}

export type RenderedPart =
  | { kind: "ranks"; values: number[]; percentDisplay?: boolean }
  | { kind: "number"; value: number; percentDisplay?: boolean }
  | { kind: "levelRange"; from: number; to: number; percentDisplay?: boolean }
  | { kind: "stat"; percentByRank: number[]; label: string };

/** Multiply every number in a rendered calculation by a constant — exact. */
export function scaleParts(
  parts: readonly RenderedPart[],
  factor: number,
): RenderedPart[] {
  return parts.map((part): RenderedPart => {
    if (part.kind === "ranks") {
      return { ...part, values: part.values.map((v) => v * factor) };
    }
    if (part.kind === "number") {
      return { ...part, value: part.value * factor };
    }
    if (part.kind === "levelRange") {
      return { ...part, from: part.from * factor, to: part.to * factor };
    }
    return {
      ...part,
      percentByRank: part.percentByRank.map((v) => v * factor),
    };
  });
}

function formatSigned(text: string, negative: boolean, first: boolean): string {
  if (first) {
    return `${negative ? "-" : ""}${text}`;
  }
  return negative ? `(-${text})` : `(+${text})`;
}

function partToString(
  part: RenderedPart,
  first: boolean,
  forcePercent: boolean,
): string {
  const suffix =
    forcePercent || (part.kind !== "stat" && part.percentDisplay === true)
      ? "%"
      : "";
  switch (part.kind) {
    case "ranks": {
      const negative = part.values.every((value) => value < 0);
      const values = negative ? part.values.map((v) => -v) : part.values;
      return formatSigned(
        `${formatRankValues(values)}${suffix}`,
        negative,
        first,
      );
    }
    case "number": {
      const negative = part.value < 0;
      const absValue = negative ? -part.value : part.value;
      return formatSigned(
        `${formatNumber(absValue)}${suffix}`,
        negative,
        first,
      );
    }
    case "levelRange": {
      const range = `${formatNumber(part.from)}-${formatNumber(part.to)}${suffix}`;
      return first ? `${range} (based on level)` : `(+${range} based on level)`;
    }
    case "stat": {
      const negative = part.percentByRank.every((value) => value < 0);
      const ratios = negative
        ? part.percentByRank.map((v) => -v)
        : part.percentByRank;
      return formatSigned(
        `${formatRankValues(ratios)}% ${part.label}`,
        negative,
        first,
      );
    }
  }
}

/**
 * Join rendered parts into display text, with numeric base parts before stat
 * scalings.
 */
export function renderParts(
  parts: readonly RenderedPart[],
  percentSuffix: boolean,
): string {
  const ordered = [
    ...parts.filter((part) => part.kind !== "stat"),
    ...parts.filter((part) => part.kind === "stat"),
  ];
  const attachToBase =
    percentSuffix && ordered[0] !== undefined && ordered[0].kind !== "stat";
  const joined = ordered
    .map((part, index) =>
      partToString(part, index === 0, attachToBase && index === 0),
    )
    .join(" ");
  return percentSuffix && !attachToBase ? `${joined}%` : joined;
}
