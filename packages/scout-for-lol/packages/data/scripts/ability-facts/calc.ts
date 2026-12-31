/**
 * CommunityDragon GameCalculation evaluation for ability-facts generation.
 */

import type { z } from "zod";
import {
  CDragonCalculationReferencePartSchema,
  CDragonCharLevelBreakpointsPartSchema,
  CDragonCharLevelInterpolationPartSchema,
  CDragonEffectValuePartSchema,
  CDragonNamedDataValuePartSchema,
  CDragonNumberPartSchema,
  CDragonStatByCoefficientPartSchema,
  CDragonStatByNamedDataValuePartSchema,
  CDragonSumOfSubPartsPartSchema,
  type CDragonGameCalculation,
} from "#scripts/update-data-dragon-schemas.ts";
import {
  cleanNumber,
  renderParts,
  scaleParts,
  statLabel,
  type RenderedPart,
} from "./format.ts";

export type SpellContext = {
  /** Lowercased DataValue name → raw (rank-0-prefixed) values. */
  dataValues: ReadonlyMap<string, readonly number[]>;
  /** Lowercased calculation key → calculation. */
  calculations: ReadonlyMap<string, CDragonGameCalculation>;
  /**
   * Effect index → per-rank numbers, parsed from the Data Dragon spell's
   * `effectBurn` (already rank-1-first). Feeds EffectValueCalculationPart.
   */
  effectRanks: ReadonlyMap<number, readonly number[]>;
  maxRank: number;
};

/** Parse Data Dragon `effectBurn` ("80/135/190") into per-index rank tables. */
export function effectRanksFrom(
  effectBurn: readonly (string | null)[] | undefined,
): Map<number, readonly number[]> {
  const effectRanks = new Map<number, readonly number[]>();
  for (const [index, burn] of (effectBurn ?? []).entries()) {
    if (burn === null || burn.length === 0) {
      continue;
    }
    const values: number[] = [];
    for (const segment of burn.split("/")) {
      values.push(Number(segment));
    }
    if (values.every((value) => Number.isFinite(value))) {
      effectRanks.set(index, values);
    }
  }
  return effectRanks;
}

/** Ranks are 1-indexed into the raw bin arrays: `values[1]` is rank 1. */
export function sliceRanks(
  values: readonly number[],
  maxRank: number,
): number[] | undefined {
  const sliced = values.slice(1, maxRank + 1);
  return sliced.length > 0 ? sliced : undefined;
}

const BREAKPOINT_KNOWN_KEYS = new Set([
  "__type",
  "mLevel",
  "mBonusPerLevelAtAndAfter",
  "mAdditionalBonusAtThisLevel",
]);

const BREAKPOINT_PART_KNOWN_KEYS = new Set([
  "__type",
  "mLevel1Value",
  "mInitialBonusPerLevel",
  "mBreakpoints",
]);

function breakpointValueAtLevel(
  part: z.infer<typeof CDragonCharLevelBreakpointsPartSchema>,
  level: number,
): number {
  let value = part.mLevel1Value ?? 0;
  let perLevel = part.mInitialBonusPerLevel ?? 0;
  const breakpoints = part.mBreakpoints ?? [];
  for (let currentLevel = 2; currentLevel <= level; currentLevel++) {
    const breakpoint = breakpoints.find(
      (entry) => entry.mLevel === currentLevel,
    );
    if (breakpoint !== undefined) {
      perLevel = breakpoint.mBonusPerLevelAtAndAfter ?? 0;
      value += breakpoint.mAdditionalBonusAtThisLevel ?? 0;
    }
    value += perLevel;
  }
  return value;
}

function renderDataValueOrStatPart(
  part: unknown,
  context: SpellContext,
): RenderedPart[] | undefined | null {
  const namedDataValue = CDragonNamedDataValuePartSchema.safeParse(part);
  if (namedDataValue.success) {
    const raw = context.dataValues.get(
      namedDataValue.data.mDataValue.toLowerCase(),
    );
    const values =
      raw === undefined ? undefined : sliceRanks(raw, context.maxRank);
    return values === undefined ? undefined : [{ kind: "ranks", values }];
  }

  const statByCoefficient = CDragonStatByCoefficientPartSchema.safeParse(part);
  if (statByCoefficient.success) {
    const label = statLabel(
      statByCoefficient.data.mStat ?? 0,
      statByCoefficient.data.mStatFormula ?? 0,
    );
    return label === undefined
      ? undefined
      : [
          {
            kind: "stat",
            percentByRank: [statByCoefficient.data.mCoefficient * 100],
            label,
          },
        ];
  }

  const statByDataValue = CDragonStatByNamedDataValuePartSchema.safeParse(part);
  if (statByDataValue.success) {
    const label = statLabel(
      statByDataValue.data.mStat ?? 0,
      statByDataValue.data.mStatFormula ?? 0,
    );
    const raw = context.dataValues.get(
      statByDataValue.data.mDataValue.toLowerCase(),
    );
    const ratios =
      label === undefined || raw === undefined
        ? undefined
        : sliceRanks(raw, context.maxRank);
    return ratios === undefined || label === undefined
      ? undefined
      : [{ kind: "stat", percentByRank: ratios.map((r) => r * 100), label }];
  }

  return null;
}

function renderLeafPart(
  part: unknown,
  context: SpellContext,
): RenderedPart[] | undefined | null {
  const numberPart = CDragonNumberPartSchema.safeParse(part);
  if (numberPart.success) {
    return [{ kind: "number", value: numberPart.data.mNumber ?? 0 }];
  }

  const effectValue = CDragonEffectValuePartSchema.safeParse(part);
  if (effectValue.success) {
    const values = context.effectRanks.get(effectValue.data.mEffectIndex ?? 0);
    return values === undefined
      ? undefined
      : [{ kind: "ranks", values: [...values] }];
  }

  const interpolation = CDragonCharLevelInterpolationPartSchema.safeParse(part);
  if (interpolation.success) {
    return [
      {
        kind: "levelRange",
        from: interpolation.data.mStartValue ?? 0,
        to: interpolation.data.mEndValue ?? 0,
      },
    ];
  }

  const breakpoints = CDragonCharLevelBreakpointsPartSchema.safeParse(part);
  if (breakpoints.success) {
    const partKeysKnown = Object.keys(breakpoints.data).every((key) =>
      BREAKPOINT_PART_KNOWN_KEYS.has(key),
    );
    const allKnown =
      partKeysKnown &&
      (breakpoints.data.mBreakpoints ?? []).every((entry) =>
        Object.keys(entry).every((key) => BREAKPOINT_KNOWN_KEYS.has(key)),
      );
    if (!allKnown) {
      return undefined;
    }
    return [
      {
        kind: "levelRange",
        from: breakpointValueAtLevel(breakpoints.data, 1),
        to: breakpointValueAtLevel(breakpoints.data, 18),
      },
    ];
  }

  return null;
}

function renderPart(
  part: unknown,
  context: SpellContext,
  inFlight: ReadonlySet<string>,
): RenderedPart[] | undefined {
  const valueOrStat = renderDataValueOrStatPart(part, context);
  if (valueOrStat !== null) {
    return valueOrStat;
  }

  const leaf = renderLeafPart(part, context);
  if (leaf !== null) {
    return leaf;
  }

  const sum = CDragonSumOfSubPartsPartSchema.safeParse(part);
  if (sum.success) {
    const rendered: RenderedPart[] = [];
    for (const subpart of sum.data.mSubparts) {
      const subRendered = renderPart(subpart, context, inFlight);
      if (subRendered === undefined) {
        return undefined;
      }
      rendered.push(...subRendered);
    }
    return rendered;
  }

  const reference = CDragonCalculationReferencePartSchema.safeParse(part);
  if (reference.success) {
    return renderCalculationParts(
      reference.data.mSpellCalculationKey,
      context,
      inFlight,
    );
  }

  return undefined;
}

function constantOf(parts: readonly RenderedPart[]): number | undefined {
  if (parts.length !== 1) {
    return undefined;
  }
  const [part] = parts;
  if (part === undefined) {
    return undefined;
  }
  if (part.kind === "number") {
    return part.value;
  }
  if (part.kind === "ranks") {
    const first = part.values[0];
    if (
      first !== undefined &&
      part.values.every((value) => cleanNumber(value) === cleanNumber(first))
    ) {
      return first;
    }
  }
  return undefined;
}

function renderBaseCalculation(
  calculation: CDragonGameCalculation,
  context: SpellContext,
  nested: ReadonlySet<string>,
): RenderedPart[] | undefined {
  if (
    calculation.__type === "GameCalculationModified" &&
    calculation.mModifiedGameCalculation !== undefined
  ) {
    return renderCalculationParts(
      calculation.mModifiedGameCalculation,
      context,
      nested,
    );
  }
  if (
    calculation.__type === "GameCalculation" &&
    calculation.mFormulaParts !== undefined
  ) {
    const parts: RenderedPart[] = [];
    for (const formulaPart of calculation.mFormulaParts) {
      const rendered = renderPart(formulaPart, context, nested);
      if (rendered === undefined) {
        return undefined;
      }
      parts.push(...rendered);
    }
    return parts;
  }
  return undefined;
}

export function renderCalculationParts(
  calculationKey: string,
  context: SpellContext,
  inFlight: ReadonlySet<string>,
): RenderedPart[] | undefined {
  const lowered = calculationKey.toLowerCase();
  if (inFlight.has(lowered)) {
    return undefined;
  }
  const calculation = context.calculations.get(lowered);
  if (calculation === undefined) {
    return undefined;
  }
  const nested = new Set([...inFlight, lowered]);
  let parts = renderBaseCalculation(calculation, context, nested);
  if (parts === undefined) {
    return undefined;
  }

  if (calculation.mMultiplier !== undefined) {
    const multiplierParts = renderPart(
      calculation.mMultiplier,
      context,
      nested,
    );
    const factor =
      multiplierParts === undefined ? undefined : constantOf(multiplierParts);
    if (factor === undefined) {
      return undefined;
    }
    parts = scaleParts(parts, factor);
  }

  if (calculation.mDisplayAsPercent === true) {
    if (parts.some((part) => part.kind === "stat")) {
      return undefined;
    }
    return scaleParts(parts, 100).map((part): RenderedPart =>
      part.kind === "stat" ? part : { ...part, percentDisplay: true },
    );
  }

  return parts;
}

/**
 * Render a spell calculation to display text, or `undefined` when any formula
 * part is not mechanically resolvable.
 */
export function renderCalculation(
  calculationKey: string,
  context: SpellContext,
  percentSuffix = false,
): string | undefined {
  const parts = renderCalculationParts(calculationKey, context, new Set());
  if (parts === undefined || parts.length === 0) {
    return undefined;
  }
  return renderParts(parts, percentSuffix);
}
