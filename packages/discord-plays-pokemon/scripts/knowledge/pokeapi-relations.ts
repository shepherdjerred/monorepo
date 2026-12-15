import { z } from "zod";
import { humanizeIdentifier } from "./model.ts";

const IntegerString = z.string().regex(/^\d+$/).transform(Number);
const OptionalIntegerString = z
  .string()
  .transform((value) => (value === "" ? undefined : Number(value)))
  .pipe(z.number().int().optional());

export const PokemonFormRows = z.array(
  z.object({
    pokemon_id: IntegerString,
    introduced_in_version_group_id: IntegerString,
    is_default: z.enum(["0", "1"]),
    is_battle_only: z.enum(["0", "1"]),
    form_order: IntegerString,
  }),
);
export const EvolutionRows = z.array(
  z.object({
    evolved_species_id: IntegerString,
    evolution_trigger_id: IntegerString,
    version_group_id: OptionalIntegerString,
    is_default: z.enum(["0", "1"]),
    trigger_item_id: OptionalIntegerString,
    minimum_level: OptionalIntegerString,
    gender_id: OptionalIntegerString,
    held_item_id: OptionalIntegerString,
    time_of_day: z.string(),
    known_move_id: OptionalIntegerString,
    known_move_type_id: OptionalIntegerString,
    minimum_happiness: OptionalIntegerString,
    minimum_beauty: OptionalIntegerString,
    relative_physical_stats: OptionalIntegerString,
    trade_species_id: OptionalIntegerString,
  }),
);
export const EvolutionTriggerRows = z.array(
  z.object({
    id: IntegerString,
    identifier: z.string().min(1),
  }),
);

export type PokemonFormRow = z.infer<typeof PokemonFormRows>[number];
export type EvolutionRow = z.infer<typeof EvolutionRows>[number];

export function generation3FriendshipCondition(
  minimumHappiness: number | undefined,
): "high friendship" | undefined {
  // PokeAPI's evolution rows identify friendship evolutions for the target
  // version group, but minimum_happiness is maintained as current data. Keep
  // the supported condition while omitting the unversioned numeric threshold.
  return minimumHappiness === undefined ? undefined : "high friendship";
}

export function requirePokeApiReference<T>(
  values: ReadonlyMap<number, T>,
  id: number,
  referencedTable: string,
  context: string,
): T {
  const value = values.get(id);
  if (value === undefined) {
    throw new Error(
      `PokeAPI ${context} references missing ${referencedTable} row ${String(id)}`,
    );
  }
  return value;
}

export function pokemonForVersion<
  T extends Readonly<{ id: number; is_default: "0" | "1" }>,
>(
  pokemon: readonly T[],
  forms: ReadonlyMap<number, readonly PokemonFormRow[]>,
  versionGroupId: number,
): T | undefined {
  const versionForms = pokemon
    .flatMap((entry) =>
      (forms.get(entry.id) ?? []).map((form) => ({ entry, form })),
    )
    .filter(
      ({ form }) =>
        form.is_default === "1" &&
        form.is_battle_only === "0" &&
        form.introduced_in_version_group_id <= versionGroupId,
    )
    .sort(
      (left, right) =>
        right.form.introduced_in_version_group_id -
          left.form.introduced_in_version_group_id ||
        left.form.form_order - right.form.form_order,
    );
  return (
    versionForms.at(0)?.entry ??
    pokemon.find((entry) => entry.is_default === "1")
  );
}

export function evolutionsForVersion(
  evolutions: readonly EvolutionRow[],
  versionGroupId: number,
): EvolutionRow[] {
  const applicable = evolutions.filter(
    (entry) =>
      entry.version_group_id !== undefined &&
      entry.version_group_id <= versionGroupId,
  );
  const latestVersionGroup = Math.max(
    ...applicable.map((entry) => entry.version_group_id ?? 0),
  );
  return Number.isFinite(latestVersionGroup)
    ? applicable.filter(
        (entry) => entry.version_group_id === latestVersionGroup,
      )
    : [];
}

export type EvolutionReferences = {
  triggers: ReadonlyMap<number, string>;
  items: ReadonlyMap<number, { identifier: string }>;
  moves: ReadonlyMap<number, { identifier: string }>;
  species: ReadonlyMap<number, { identifier: string }>;
  types: ReadonlyMap<number, string>;
};

export function emeraldShedinjaEvolutionCondition(
  trigger: string,
  evolvedSpeciesIdentifier: string,
): string | undefined {
  if (trigger !== "shed") return undefined;
  if (evolvedSpeciesIdentifier !== "shedinja") {
    throw new Error(
      `PokeAPI shed evolution unexpectedly targets ${evolvedSpeciesIdentifier}`,
    );
  }
  return "Emerald special: when Nincada evolves at level 20, Shedinja is created alongside Ninjask only with an empty party slot; evidence: species:shedinja-creation-emerald";
}

export function emeraldWurmpleEvolutionCondition(
  trigger: string,
  evolvedSpeciesIdentifier: string,
  minimumLevel: number | undefined,
): string | undefined {
  if (
    evolvedSpeciesIdentifier !== "silcoon" &&
    evolvedSpeciesIdentifier !== "cascoon"
  ) {
    return undefined;
  }
  if (trigger !== "level-up" || minimumLevel !== 7) {
    throw new Error(
      `PokeAPI ${evolvedSpeciesIdentifier} evolution no longer has the expected level-7 level-up condition`,
    );
  }
  const branch =
    evolvedSpeciesIdentifier === "silcoon"
      ? "0-4 produces Silcoon"
      : "5-9 produces Cascoon";
  return `Level Up, level 7; Emerald branch is fixed by Wurmple's hidden upper personality value modulo 10 (${branch}), not player choice; evidence: species:wurmple-evolution-branch-emerald`;
}

type SpeciesReference = Readonly<{
  id: number;
  identifier: string;
  generation_id: number;
  evolves_from_species_id?: number | undefined;
}>;

function formatRelativePhysicalStats(value: number): string {
  if (value < 0) return "Attack below Defense";
  if (value > 0) return "Attack above Defense";
  return "Attack equal to Defense";
}

function appendItemEvolutionDetails(
  details: string[],
  evolution: EvolutionRow,
  references: EvolutionReferences,
): void {
  if (evolution.trigger_item_id !== undefined) {
    const item = requirePokeApiReference(
      references.items,
      evolution.trigger_item_id,
      "items",
      `trigger item for species ${String(evolution.evolved_species_id)}`,
    );
    details.push(humanizeIdentifier(item.identifier));
  }
  if (evolution.held_item_id !== undefined) {
    const item = requirePokeApiReference(
      references.items,
      evolution.held_item_id,
      "items",
      `held item for species ${String(evolution.evolved_species_id)}`,
    );
    details.push(`holding ${humanizeIdentifier(item.identifier)}`);
  }
}

function appendMoveAndTradeEvolutionDetails(
  details: string[],
  evolution: EvolutionRow,
  references: EvolutionReferences,
): void {
  if (evolution.known_move_id !== undefined) {
    const move = requirePokeApiReference(
      references.moves,
      evolution.known_move_id,
      "moves",
      `known move for species ${String(evolution.evolved_species_id)}`,
    );
    details.push(`knowing ${humanizeIdentifier(move.identifier)}`);
  }
  if (evolution.known_move_type_id !== undefined) {
    const type = requirePokeApiReference(
      references.types,
      evolution.known_move_type_id,
      "types",
      `known move type for species ${String(evolution.evolved_species_id)}`,
    );
    details.push(`knowing a ${type}-type move`);
  }
  if (evolution.trade_species_id !== undefined) {
    const species = requirePokeApiReference(
      references.species,
      evolution.trade_species_id,
      "pokemon_species",
      `trade species for species ${String(evolution.evolved_species_id)}`,
    );
    details.push(`for ${humanizeIdentifier(species.identifier)}`);
  }
}

function appendScalarEvolutionDetails(
  details: string[],
  evolution: EvolutionRow,
): void {
  const friendship = generation3FriendshipCondition(
    evolution.minimum_happiness,
  );
  if (friendship !== undefined) {
    details.push(friendship);
  }
  if (evolution.minimum_beauty !== undefined) {
    details.push(`beauty ${String(evolution.minimum_beauty)}+`);
  }
  if (evolution.time_of_day.length > 0) {
    details.push(evolution.time_of_day);
  }
}

function appendTrailingEvolutionDetails(
  details: string[],
  evolution: EvolutionRow,
): void {
  if (evolution.gender_id !== undefined) {
    details.push(`gender id ${String(evolution.gender_id)}`);
  }
  if (evolution.relative_physical_stats !== undefined) {
    details.push(
      formatRelativePhysicalStats(evolution.relative_physical_stats),
    );
  }
}

function evolutionCondition(
  evolution: EvolutionRow,
  references: EvolutionReferences,
): string {
  const trigger = requirePokeApiReference(
    references.triggers,
    evolution.evolution_trigger_id,
    "evolution_triggers",
    `evolution for species ${String(evolution.evolved_species_id)}`,
  );
  const evolvedSpecies = requirePokeApiReference(
    references.species,
    evolution.evolved_species_id,
    "pokemon_species",
    `evolution target ${String(evolution.evolved_species_id)}`,
  );
  const emeraldShedinja = emeraldShedinjaEvolutionCondition(
    trigger,
    evolvedSpecies.identifier,
  );
  if (emeraldShedinja !== undefined) return emeraldShedinja;
  const emeraldWurmple = emeraldWurmpleEvolutionCondition(
    trigger,
    evolvedSpecies.identifier,
    evolution.minimum_level,
  );
  if (emeraldWurmple !== undefined) return emeraldWurmple;

  const details: string[] = [humanizeIdentifier(trigger)];
  if (evolution.minimum_level !== undefined) {
    details.push(`level ${String(evolution.minimum_level)}`);
  }
  appendItemEvolutionDetails(details, evolution, references);
  appendScalarEvolutionDetails(details, evolution);
  appendMoveAndTradeEvolutionDetails(details, evolution, references);
  appendTrailingEvolutionDetails(details, evolution);
  return details.join(", ");
}

export function evolutionLine(
  species: Readonly<{ id: number; identifier: string }>,
  evolutions: readonly EvolutionRow[],
  references: EvolutionReferences,
): string {
  if (evolutions.length === 0) {
    throw new Error(
      `PokeAPI species ${species.identifier} has no applicable evolution condition`,
    );
  }
  return evolutions
    .map(
      (evolution) =>
        `${humanizeIdentifier(species.identifier)} (${evolutionCondition(evolution, references)})`,
    )
    .join(" or ");
}

export function speciesEvolutionLines(
  input: Readonly<{
    species: SpeciesReference;
    speciesById: ReadonlyMap<number, SpeciesReference>;
    speciesByPredecessor: ReadonlyMap<number, readonly SpeciesReference[]>;
    evolutionsBySpecies: ReadonlyMap<number, readonly EvolutionRow[]>;
    versionGroupId: number;
    generationId: number;
    references: EvolutionReferences;
  }>,
): Readonly<{ predecessor: string; successors: string[] }> {
  const predecessorSpecies =
    input.species.evolves_from_species_id === undefined
      ? undefined
      : requirePokeApiReference(
          input.speciesById,
          input.species.evolves_from_species_id,
          "pokemon_species",
          `evolution predecessor for species ${input.species.identifier}`,
        );
  const predecessor =
    predecessorSpecies === undefined ||
    predecessorSpecies.generation_id > input.generationId
      ? "none"
      : evolutionLine(
          predecessorSpecies,
          evolutionsForVersion(
            input.evolutionsBySpecies.get(input.species.id) ?? [],
            input.versionGroupId,
          ),
          input.references,
        );
  const successors = (
    input.speciesByPredecessor.get(input.species.id) ?? []
  ).map((successor) =>
    evolutionLine(
      successor,
      evolutionsForVersion(
        input.evolutionsBySpecies.get(successor.id) ?? [],
        input.versionGroupId,
      ),
      input.references,
    ),
  );
  return { predecessor, successors };
}
