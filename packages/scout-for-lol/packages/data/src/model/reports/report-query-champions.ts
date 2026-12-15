import { z } from "zod";
import championData from "#src/data-dragon/assets/champion.json" with { type: "json" };
import { editDistance } from "#src/model/core/edit-distance.ts";

const ChampionCatalogSchema = z.object({
  data: z.record(
    z.string(),
    z.object({
      id: z.string().min(1),
      key: z.coerce.number().int().positive(),
      name: z.string().min(1),
    }),
  ),
});

export type ReportChampion = {
  id: number;
  name: string;
};

const champions: ReportChampion[] = Object.values(
  ChampionCatalogSchema.parse(championData).data,
)
  .filter((champion) => !champion.id.startsWith("Jade_"))
  .map((champion) => ({ id: champion.key, name: champion.name }))
  .toSorted((left, right) => left.name.localeCompare(right.name));

const championByName = new Map(
  champions.map((champion) => [normalizeName(champion.name), champion]),
);

export function resolveReportChampion(
  name: string,
): ReportChampion | undefined {
  return championByName.get(normalizeName(name));
}

export function closestChampionName(name: string): string | undefined {
  const normalized = normalizeName(name);
  const ranked = champions
    .map((champion) => ({
      name: champion.name,
      distance: editDistance(normalized, normalizeName(champion.name)),
    }))
    .toSorted((left, right) => left.distance - right.distance);
  const closest = ranked[0];
  if (closest === undefined) {
    return undefined;
  }
  const threshold = Math.max(2, Math.floor(normalized.length / 3));
  return closest.distance <= threshold ? closest.name : undefined;
}

function normalizeName(name: string): string {
  return name.trim().toLocaleLowerCase("en-US");
}
