/**
 * Tooltip token resolution and markup stripping for ability-facts generation.
 */

import type { ChampionSpell } from "#src/data-dragon/champion.ts";
import {
  renderCalculation,
  renderCalculationParts,
  sliceRanks,
  type SpellContext,
} from "./calc.ts";
import { formatRankValues, renderParts, scaleParts } from "./format.ts";

// Match `{{ token }}` plus an optional trailing `%` without super-linear backtracking.
const TOKEN_PATTERN = /\{\{([^{}]*)\}\}(%?)/g;
// e.g. "rdamage", "slowamount*100", "spell.pykeq:totaldamage", "cost*0.5"
const TOKEN_BODY_PATTERN =
  /^(?:spell\.(?<spell>\w+):)?(?<name>\w+)(?:\*(?<factor>-?\d+(?:\.\d+)?))?$/i;

export function stripTooltipMarkup(text: string): string {
  return text
    .replaceAll(/<br\s*\/?>/gi, " ")
    .replaceAll(/<[^>]+>/g, "")
    .replaceAll(/%i:\w+%/g, "")
    .replaceAll("&nbsp;", " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

export type TooltipResolutionInput = {
  ddragonSpell: ChampionSpell | undefined;
  /** Resource name from the champion's `partype` (e.g. "Mana"). */
  resourceName: string;
  context: SpellContext;
  /** Lowercased bin spell name → context, for `spell.other:name` tokens. */
  spellContextsByName: ReadonlyMap<string, SpellContext>;
};

function resolveDDragonField(
  lowered: string,
  ddragonSpell: ChampionSpell,
  percent: string,
): string | undefined {
  if (lowered === "cost") {
    return `${ddragonSpell.costBurn}${percent}`;
  }
  if (lowered === "cooldown") {
    return `${ddragonSpell.cooldownBurn}${percent}`;
  }
  if (lowered === "maxrank") {
    return `${String(ddragonSpell.maxrank)}${percent}`;
  }
  const effectMatch = /^e(\d+)$/.exec(lowered);
  if (effectMatch === null) {
    return undefined;
  }
  const effect = ddragonSpell.effectBurn[Number(effectMatch[1])];
  return effect !== null && effect !== undefined && effect.length > 0
    ? `${effect}${percent}`
    : undefined;
}

function resolveSimpleName(
  name: string,
  input: TooltipResolutionInput,
  percentSuffix: boolean,
): string | undefined {
  const lowered = name.toLowerCase();
  const percent = percentSuffix ? "%" : "";

  if (lowered === "spellmodifierdescriptionappend") {
    return percent;
  }
  if (lowered === "abilityresourcename") {
    return `${input.resourceName}${percent}`;
  }

  if (input.ddragonSpell !== undefined) {
    const ddragonValue = resolveDDragonField(
      lowered,
      input.ddragonSpell,
      percent,
    );
    if (ddragonValue !== undefined || /^e\d+$/.test(lowered)) {
      return ddragonValue;
    }
  }

  const calculated = renderCalculation(lowered, input.context, percentSuffix);
  if (calculated !== undefined) {
    return calculated;
  }

  const raw = input.context.dataValues.get(lowered);
  const values =
    raw === undefined ? undefined : sliceRanks(raw, input.context.maxRank);
  return values === undefined
    ? undefined
    : `${formatRankValues(values)}${percent}`;
}

function resolveScaledName(
  name: string,
  factor: number,
  context: SpellContext,
  percentSuffix: boolean,
): string | undefined {
  const percent = percentSuffix ? "%" : "";
  const raw = context.dataValues.get(name.toLowerCase());
  const values =
    raw === undefined ? undefined : sliceRanks(raw, context.maxRank);
  if (values !== undefined) {
    return `${formatRankValues(values.map((value) => value * factor))}${percent}`;
  }
  const parts = renderCalculationParts(name.toLowerCase(), context, new Set());
  if (parts !== undefined && parts.length > 0) {
    return renderParts(scaleParts(parts, factor), percentSuffix);
  }
  return undefined;
}

export type ResolvedTooltip = {
  text: string;
  unresolved: string[];
};

/**
 * Substitute every `{{ token }}` in a Data Dragon tooltip that resolves
 * mechanically; leave the rest as literal tokens and report them.
 */
export function resolveTooltip(
  tooltip: string,
  input: TooltipResolutionInput,
): ResolvedTooltip {
  const unresolved: string[] = [];
  const substituted = tooltip.replaceAll(
    TOKEN_PATTERN,
    (match: string, rawBody: string, percentMark: string) => {
      const body = rawBody.trim();
      const percentSuffix = percentMark === "%";
      const parsed = TOKEN_BODY_PATTERN.exec(body);
      const name = parsed?.groups?.["name"];
      if (name === undefined) {
        unresolved.push(body);
        return match;
      }
      const spell = parsed?.groups?.["spell"];
      const factor = parsed?.groups?.["factor"];

      let scopedInput = input;
      if (spell !== undefined) {
        const otherContext = input.spellContextsByName.get(spell.toLowerCase());
        if (otherContext === undefined) {
          unresolved.push(body);
          return match;
        }
        scopedInput = {
          ...input,
          ddragonSpell: undefined,
          context: otherContext,
        };
      }

      const resolved =
        factor === undefined
          ? resolveSimpleName(name, scopedInput, percentSuffix)
          : resolveScaledName(
              name,
              Number(factor),
              scopedInput.context,
              percentSuffix,
            );
      if (resolved === undefined) {
        unresolved.push(body);
        return match;
      }
      return resolved;
    },
  );

  return { text: stripTooltipMarkup(substituted), unresolved };
}
