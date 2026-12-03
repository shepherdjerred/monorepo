import { getChampionIdByName } from "#src/model/riot/champion-registry.ts";
import type { EvalReport } from "#src/tips/eval/report.ts";
import { loadChampionGrounding } from "#src/tips/grounding.ts";
import { type WikiClient, prefetchChampionWiki } from "#src/tips/wiki.ts";

async function groundingByName(name: string) {
  const id = getChampionIdByName(name);
  if (id === undefined) {
    throw new Error(`the report names an unknown champion: ${name}`);
  }
  return loadChampionGrounding(id);
}

/**
 * Every accepted unit of the reports, with the grounding of each set's
 * champions and the wiki notes of the unit's champions, so a re-judge sees the
 * same facts the generator did.
 */
export async function reportedUnits(
  reports: readonly EvalReport[],
  wiki: WikiClient,
) {
  const units = reports.flatMap((report) =>
    report.cases.flatMap((entry, caseIndex) =>
      entry.status === "dropped" ? [] : [{ report, entry, caseIndex }],
    ),
  );
  return Promise.all(
    units.map(async ({ report, entry, caseIndex }) => {
      const sets = await Promise.all(
        entry.sets.map(async (set) => ({
          subject: await groundingByName(set.champion),
          opponent:
            set.opponent === undefined
              ? undefined
              : await groundingByName(set.opponent),
          tips: set.tips.map((tip) => tip.text),
        })),
      );
      const names = [
        ...new Set(
          sets.flatMap((set) => [
            set.subject.name,
            ...(set.opponent === undefined ? [] : [set.opponent.name]),
          ]),
        ),
      ];
      const pre = await prefetchChampionWiki(wiki, names);
      const notes = new Map(
        names.map((name, index) => [name, pre.notes[index] ?? ""] as const),
      );
      return { report, entry, caseIndex, sets, notes };
    }),
  );
}
