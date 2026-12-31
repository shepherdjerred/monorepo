/**
 * Ability-facts generation: merge committed Data Dragon spell data (cooldowns,
 * costs, ranges, tooltips) with CommunityDragon champion bins (DataValues and
 * spell calculations) into `src/data-dragon/assets/ability-facts/{Key}.json`.
 *
 * Resolution doctrine: NEVER guess. A `{{ placeholder }}` token is substituted
 * only when it maps onto data we can read mechanically (a DataValue rank table,
 * a calculation whose every formula part is a known type, a Data Dragon burn
 * string). Anything else stays a literal token and is recorded in that
 * ability's `unresolved[]` so downstream consumers can decline honestly.
 */

import { z } from "zod";
import {
  CDragonCharacterRecordSchema,
  CDragonChampionBinSchema,
  CDragonSpellObjectSchema,
  type CDragonGameCalculation,
  type CDragonSpellRecord,
} from "./update-data-dragon-schemas.ts";
import { buildAbilityMechanics } from "./ability-mechanics.ts";
import {
  effectRanksFrom,
  sliceRanks,
  type SpellContext,
} from "./ability-facts/calc.ts";
import { cleanNumber } from "./ability-facts/format.ts";
import { resolveTooltip } from "./ability-facts/tooltip.ts";
import {
  ChampionAbilityFactsSchema,
  type AbilityFacts,
  type AbilitySlot,
  type ChampionAbilityFacts,
} from "#src/data-dragon/ability-facts.ts";
import {
  ChampionSpellSchema,
  type ChampionSpell,
} from "#src/data-dragon/champion.ts";

const DataDragonChampionFileSchema = z.object({
  data: z.record(
    z.string(),
    z.object({
      id: z.string(),
      name: z.string(),
      partype: z.string(),
      spells: z.array(ChampionSpellSchema).length(4),
      passive: z.object({ name: z.string(), description: z.string() }),
    }),
  ),
});

function spellContextFrom(
  record: CDragonSpellRecord | undefined,
  maxRank: number,
  effectBurn?: readonly (string | null)[],
): SpellContext {
  const dataValues = new Map<string, readonly number[]>();
  const calculations = new Map<string, CDragonGameCalculation>();
  for (const dataValue of record?.DataValues ?? []) {
    if (dataValue.values !== undefined && dataValue.values.length > 0) {
      dataValues.set(dataValue.name.toLowerCase(), dataValue.values);
    }
  }
  for (const [key, calculation] of Object.entries(
    record?.mSpellCalculations ?? {},
  )) {
    calculations.set(key.toLowerCase(), calculation);
  }
  return {
    dataValues,
    calculations,
    effectRanks: effectRanksFrom(effectBurn),
    maxRank,
  };
}

function lastSegment(path: string): string {
  const segments = path.split("/");
  return segments.at(-1) ?? path;
}

type BinSpells = {
  /** Lowercased full bin key → spell record. */
  byKey: ReadonlyMap<string, CDragonSpellRecord>;
  /** Lowercased final path segment → full keys carrying it. */
  keysBySegment: ReadonlyMap<string, readonly string[]>;
  characterRecord: z.infer<typeof CDragonCharacterRecordSchema>;
};

/**
 * Index a champion bin's SpellObjects and locate its CharacterRecord.
 * Throws on structural surprises — the generator must fail loudly rather
 * than commit silently-empty facts.
 */
export function indexChampionBin(championKey: string, bin: unknown): BinSpells {
  const parsedBin = CDragonChampionBinSchema.parse(bin);
  const byKey = new Map<string, CDragonSpellRecord>();
  const keysBySegment = new Map<string, string[]>();
  let characterRecord: z.infer<typeof CDragonCharacterRecordSchema> | undefined;

  const characterRecordKey = `characters/${championKey.toLowerCase()}/characterrecords/root`;

  const BinEntryProbeSchema = z.looseObject({ __type: z.string().optional() });
  for (const [key, value] of Object.entries(parsedBin)) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      continue;
    }
    const typed = BinEntryProbeSchema.parse(value);
    if (typed.__type === "SpellObject") {
      const spellObject = CDragonSpellObjectSchema.parse(value);
      const loweredKey = key.toLowerCase();
      byKey.set(loweredKey, spellObject.mSpell ?? {});
      const segment = lastSegment(loweredKey);
      const existing = keysBySegment.get(segment) ?? [];
      keysBySegment.set(segment, [...existing, loweredKey]);
    } else if (
      typed.__type === "CharacterRecord" &&
      key.toLowerCase() === characterRecordKey
    ) {
      characterRecord = CDragonCharacterRecordSchema.parse(value);
    }
  }

  if (characterRecord === undefined) {
    throw new Error(
      `Champion bin for ${championKey} has no ${characterRecordKey} entry`,
    );
  }
  return { byKey, keysBySegment, characterRecord };
}

function findSlotSpell(
  championKey: string,
  binSpells: BinSpells,
  spellName: string | undefined,
  ddragonSpellId: string,
): { key: string; record: CDragonSpellRecord } | undefined {
  const prefix = `characters/${championKey.toLowerCase()}/spells/`;
  if (spellName !== undefined) {
    const candidate = spellName.toLowerCase().includes("characters/")
      ? spellName.toLowerCase()
      : `${prefix}${spellName.toLowerCase()}`;
    const found = binSpells.byKey.get(candidate);
    if (found !== undefined) {
      return { key: candidate, record: found };
    }
  }
  const bySegment = binSpells.keysBySegment.get(ddragonSpellId.toLowerCase());
  if (bySegment?.length === 1 && bySegment[0] !== undefined) {
    const record = binSpells.byKey.get(bySegment[0]);
    return record === undefined ? undefined : { key: bySegment[0], record };
  }
  return undefined;
}

function extractDataValues(
  record: CDragonSpellRecord | undefined,
  maxRank: number,
): Record<string, number[]> {
  const dataValues: Record<string, number[]> = {};
  for (const dataValue of record?.DataValues ?? []) {
    if (dataValue.values === undefined || dataValue.values.length === 0) {
      continue;
    }
    const values = sliceRanks(dataValue.values, maxRank);
    if (values !== undefined) {
      dataValues[dataValue.name] = values.map((v) => cleanNumber(v));
    }
  }
  return dataValues;
}

function buildSlotAbility(input: {
  ddragonSpell: ChampionSpell;
  record: CDragonSpellRecord | undefined;
  slotKey: string | undefined;
  resourceName: string;
  spellContextsByName: ReadonlyMap<string, SpellContext>;
  binSpells: BinSpells;
}): AbilityFacts {
  const { ddragonSpell, record, slotKey, resourceName, spellContextsByName } =
    input;
  const context = spellContextFrom(
    record,
    ddragonSpell.maxrank,
    ddragonSpell.effectBurn,
  );
  const resolvedTooltip = resolveTooltip(ddragonSpell.tooltip, {
    ddragonSpell,
    resourceName,
    context,
    spellContextsByName,
  });
  const resolvedCostType = resolveTooltip(ddragonSpell.costType, {
    ddragonSpell,
    resourceName,
    context,
    spellContextsByName,
  });
  const mechanics =
    slotKey === undefined
      ? undefined
      : buildAbilityMechanics(input.binSpells.byKey, slotKey, cleanNumber);
  return {
    name: ddragonSpell.name,
    maxRank: ddragonSpell.maxrank,
    cooldownByRank: ddragonSpell.cooldown.slice(0, ddragonSpell.maxrank),
    costByRank: ddragonSpell.cost.slice(0, ddragonSpell.maxrank),
    costType: resolvedCostType.text,
    rangeByRank: ddragonSpell.range.slice(0, ddragonSpell.maxrank),
    dataValues: extractDataValues(record, ddragonSpell.maxrank),
    resolvedDescription: resolvedTooltip.text,
    unresolved: [...resolvedTooltip.unresolved, ...resolvedCostType.unresolved],
    ...(mechanics === undefined ? {} : { mechanics }),
  };
}

function buildPassiveAbility(input: {
  passive: { name: string; description: string };
  passiveKey: string | undefined;
  passiveRecord: CDragonSpellRecord | undefined;
  passiveContext: SpellContext;
  resourceName: string;
  spellContextsByName: ReadonlyMap<string, SpellContext>;
  binSpells: BinSpells;
}): AbilityFacts {
  const resolvedPassive = resolveTooltip(input.passive.description, {
    ddragonSpell: undefined,
    resourceName: input.resourceName,
    context: input.passiveContext,
    spellContextsByName: input.spellContextsByName,
  });
  const passiveMechanics =
    input.passiveKey === undefined
      ? undefined
      : buildAbilityMechanics(
          input.binSpells.byKey,
          input.passiveKey.toLowerCase(),
          cleanNumber,
        );
  return {
    name: input.passive.name,
    maxRank: 1,
    cooldownByRank: [],
    costByRank: [],
    costType: "No Cost",
    rangeByRank: [],
    dataValues: extractDataValues(input.passiveRecord, 1),
    resolvedDescription: resolvedPassive.text,
    unresolved: resolvedPassive.unresolved,
    ...(passiveMechanics === undefined ? {} : { mechanics: passiveMechanics }),
  };
}

const SLOT_ORDER = ["Q", "W", "E", "R"] as const;

export type ChampionAbilityFactsBuild = {
  facts: ChampionAbilityFacts;
  /** Slots whose bin spell could not be located (facts fall back to Data Dragon only). */
  slotsWithoutBinSpell: AbilitySlot[];
};

/**
 * Build one champion's ability-facts file from its committed Data Dragon
 * champion JSON and its CommunityDragon bin. Pure — no filesystem, no network.
 */
export function buildChampionAbilityFacts(input: {
  championKey: string;
  ddragonChampionFile: unknown;
  bin: unknown;
}): ChampionAbilityFactsBuild {
  const { championKey } = input;
  const parsed = DataDragonChampionFileSchema.parse(input.ddragonChampionFile);
  const champion = parsed.data[championKey];
  if (champion === undefined) {
    throw new Error(
      `Data Dragon champion file for ${championKey} has no data.${championKey} record`,
    );
  }

  const binSpells = indexChampionBin(championKey, input.bin);
  const slotsWithoutBinSpell: AbilitySlot[] = [];
  const spellContextsByName = new Map<string, SpellContext>();

  const passiveKey = binSpells.characterRecord.mCharacterPassiveSpell;
  const passiveRecord =
    passiveKey === undefined
      ? undefined
      : binSpells.byKey.get(passiveKey.toLowerCase());
  const passiveContext = spellContextFrom(passiveRecord, 1);
  if (passiveKey !== undefined && passiveRecord !== undefined) {
    spellContextsByName.set(
      lastSegment(passiveKey).toLowerCase(),
      passiveContext,
    );
  }

  const slotMatches = champion.spells.map((ddragonSpell, index) => {
    const spellName = binSpells.characterRecord.spellNames?.[index];
    const found = findSlotSpell(
      championKey,
      binSpells,
      spellName,
      ddragonSpell.id,
    );
    if (found !== undefined) {
      const context = spellContextFrom(
        found.record,
        ddragonSpell.maxrank,
        ddragonSpell.effectBurn,
      );
      spellContextsByName.set(ddragonSpell.id.toLowerCase(), context);
      if (spellName !== undefined) {
        spellContextsByName.set(lastSegment(spellName).toLowerCase(), context);
      }
    }
    return found;
  });

  const abilities: Partial<Record<AbilitySlot, AbilityFacts>> = {};
  for (const [index, slot] of SLOT_ORDER.entries()) {
    const ddragonSpell = champion.spells[index];
    if (ddragonSpell === undefined) {
      throw new Error(`Champion ${championKey} is missing spell slot ${slot}`);
    }
    const found = slotMatches[index];
    if (found === undefined) {
      slotsWithoutBinSpell.push(slot);
    }
    abilities[slot] = buildSlotAbility({
      ddragonSpell,
      record: found?.record,
      slotKey: found?.key,
      resourceName: champion.partype,
      spellContextsByName,
      binSpells,
    });
  }

  if (passiveRecord === undefined) {
    slotsWithoutBinSpell.push("passive");
  }
  abilities.passive = buildPassiveAbility({
    passive: champion.passive,
    passiveKey,
    passiveRecord,
    passiveContext,
    resourceName: champion.partype,
    spellContextsByName,
    binSpells,
  });

  const facts = ChampionAbilityFactsSchema.parse({
    championKey,
    championName: champion.name,
    abilities,
  });
  return { facts, slotsWithoutBinSpell };
}

export type AbilityFactsCoverage = {
  championsProcessed: number;
  abilitiesTotal: number;
  abilitiesFullyResolved: number;
  abilitiesWithUnresolved: number;
  /** Unresolved token → occurrence count, for the coverage report. */
  unresolvedTokenCounts: Map<string, number>;
  slotsWithoutBinSpell: number;
};

export function emptyCoverage(): AbilityFactsCoverage {
  return {
    championsProcessed: 0,
    abilitiesTotal: 0,
    abilitiesFullyResolved: 0,
    abilitiesWithUnresolved: 0,
    unresolvedTokenCounts: new Map(),
    slotsWithoutBinSpell: 0,
  };
}

export function accumulateCoverage(
  coverage: AbilityFactsCoverage,
  build: ChampionAbilityFactsBuild,
): void {
  coverage.championsProcessed += 1;
  coverage.slotsWithoutBinSpell += build.slotsWithoutBinSpell.length;
  for (const ability of Object.values(build.facts.abilities)) {
    coverage.abilitiesTotal += 1;
    if (ability.unresolved.length === 0) {
      coverage.abilitiesFullyResolved += 1;
    } else {
      coverage.abilitiesWithUnresolved += 1;
      for (const token of ability.unresolved) {
        coverage.unresolvedTokenCounts.set(
          token,
          (coverage.unresolvedTokenCounts.get(token) ?? 0) + 1,
        );
      }
    }
  }
}

export type GenerateAbilityFactsOptions = {
  championKeys: readonly string[];
  assetsDir: string;
  /** Fetch + JSON-parse a champion's CommunityDragon bin. */
  fetchBin: (championKey: string) => Promise<unknown>;
  log?: (line: string) => void;
};

/**
 * Generate `assets/ability-facts/{Key}.json` for every champion. Fails loudly
 * (throws) when ANY champion's bin cannot be fetched or parsed.
 */
export async function generateAbilityFactsAssets(
  options: GenerateAbilityFactsOptions,
): Promise<AbilityFactsCoverage> {
  const log =
    options.log ??
    ((line: string) => {
      console.log(line);
    });
  const coverage = emptyCoverage();
  const failures: { championKey: string; error: unknown }[] = [];

  for (const championKey of options.championKeys) {
    try {
      const ddragonChampionFile: unknown = await Bun.file(
        `${options.assetsDir}/champion/${championKey}.json`,
      ).json();
      const bin = await options.fetchBin(championKey);
      const build = buildChampionAbilityFacts({
        championKey,
        ddragonChampionFile,
        bin,
      });
      await Bun.write(
        `${options.assetsDir}/ability-facts/${championKey}.json`,
        `${JSON.stringify(build.facts, null, 2)}\n`,
      );
      accumulateCoverage(coverage, build);
      if (coverage.championsProcessed % 20 === 0) {
        log(
          `  Generated ability facts for ${String(coverage.championsProcessed)}/${String(options.championKeys.length)} champions...`,
        );
      }
    } catch (error) {
      failures.push({ championKey, error });
    }
  }

  printCoverageSummary(coverage, log);

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(
        `❌ Ability facts failed for ${failure.championKey}: ${String(failure.error)}`,
      );
    }
    throw new Error(
      `ability-facts generation failed for ${String(failures.length)} champion(s)`,
    );
  }
  return coverage;
}

export function printCoverageSummary(
  coverage: AbilityFactsCoverage,
  log: (line: string) => void = (line) => {
    console.log(line);
  },
): void {
  log("");
  log("Ability-facts coverage:");
  log(`  champions processed:        ${String(coverage.championsProcessed)}`);
  log(`  abilities total:            ${String(coverage.abilitiesTotal)}`);
  log(
    `  fully resolved:             ${String(coverage.abilitiesFullyResolved)}`,
  );
  log(
    `  with unresolved tokens:     ${String(coverage.abilitiesWithUnresolved)}`,
  );
  log(`  slots without a bin spell:  ${String(coverage.slotsWithoutBinSpell)}`);
  const topTokens = [...coverage.unresolvedTokenCounts.entries()]
    .toSorted((left, right) => right[1] - left[1])
    .slice(0, 20);
  if (topTokens.length > 0) {
    log("  most frequent unresolved tokens:");
    for (const [token, count] of topTokens) {
      log(`    ${String(count).padStart(4)}  ${token}`);
    }
  }
}
